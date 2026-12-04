#!/usr/bin/env bash
exec python3 /dev/fd/3 "$@" 3<<'PY'
import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time


DAY = 86400
CHROME_EXECUTABLES = {"chrome", "chromium", "chromium-browser"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("studio_root", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    root = args.studio_root.resolve(strict=True)
    root_info = root.lstat()
    protected_root = root_info.st_uid == 0 and not root_info.st_mode & 0o022
    if not stat.S_ISDIR(root_info.st_mode) or (root_info.st_uid != os.geteuid() and not protected_root):
        parser.error("studio-root must be a service-owned or protected root-owned directory")
    now = time.time()
    # Multica owns workspace retention through MULTICA_GC_COMPLETED_TASK_TTL=168h.
    prune_builds(root, args.dry_run)
    prune_worktrees(root / "repo", args.dry_run)
    runs = root / "runs"
    if owned(runs, stat.S_ISDIR):
        rotate_log(runs / "multica.log", args.dry_run)
    for output_root in (runs, root / "home/.cache/loginom-runs"):
        if not owned(output_root, stat.S_ISDIR) or output_root.resolve() != output_root:
            continue
        chrome_runs = reap_chrome(output_root, args.dry_run)
        if chrome_runs is None:
            print("run retention skipped: could not verify process profiles", file=sys.stderr)
            continue
        for directory in directories(output_root):
            if directory.name in chrome_runs:
                continue
            finished = finished_run(directory)
            if finished and finished < now - 30 * DAY:
                remove(directory, args.dry_run)

    disk = os.statvfs("/")
    used = disk.f_blocks - disk.f_bfree
    percent = (100 * used + used + disk.f_bavail - 1) // (used + disk.f_bavail)
    if percent >= 90:
        print(f"DISK_WARNING: root filesystem at {percent}%", file=sys.stderr)
        return 10
    return 0


def reap_chrome(runs, dry_run):
    protected_runs = set()
    scan_complete = True
    can_signal = hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal")
    uptime = time.clock_gettime(time.CLOCK_BOOTTIME)
    ticks = os.sysconf("SC_CLK_TCK")
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal() or not owned(proc, stat.S_ISDIR):
            continue
        try:
            profiles = chrome_profiles(proc)
        except (FileNotFoundError, ProcessLookupError):
            continue
        except OSError:
            scan_complete = False
            continue
        try:
            profiles = [resolve_chrome_alias(proc, profile) for profile in profiles]
        except (OSError, ValueError, RuntimeError):
            if proc.exists():
                scan_complete = False
            continue
        # Preserve evidence even when age, parent, or profile ownership precludes a signal.
        local = [profile.relative_to(runs).parts for profile in profiles if profile.is_relative_to(runs)]
        protected_runs.update(parts[0] for parts in local if len(parts) >= 2)
        if not local or not can_signal or len(profiles) != 1:
            continue
        identity = orphan_chrome_identity(proc, uptime, ticks)
        if identity is None:
            continue
        try:
            fd = os.pidfd_open(int(proc.name))
        except OSError:
            continue
        try:
            profile = chrome_profile(proc, runs)
            if profile is None:
                continue
            protected_runs.add(profile.relative_to(runs).parts[0])
            if profile != profiles[0] or identity != orphan_chrome_identity(proc, uptime, ticks):
                continue
            if dry_run:
                print(f"[dry-run] terminate orphan Chrome PID {proc.name}")
                continue
            signal.pidfd_send_signal(fd, signal.SIGTERM)
            print(f"terminate orphan Chrome PID {proc.name}")
        except (OSError, ValueError, RuntimeError):
            continue
        finally:
            os.close(fd)
    return protected_runs if scan_complete else None


def orphan_chrome_identity(proc, uptime, ticks):
    try:
        fields = (proc / "stat").read_text().rsplit(")", 1)[1].split()
        started = int(fields[19])
        if uptime - started / ticks <= 3600 or not verified_chrome_guardian(proc.parent / fields[1]):
            return None
        exe = os.readlink(proc / "exe")
        if Path(exe).name not in CHROME_EXECUTABLES:
            return None
        uid = str(os.geteuid())
        status = (proc / "status").read_text().splitlines()
        owner = next((line.split()[1:3] for line in status if line.startswith("Uid:")), [])
        if owner == [uid, uid]:
            return started, exe
    except (OSError, IndexError, ValueError):
        pass
    return None


def verified_chrome_guardian(parent):
    if parent.name == "1":
        return True
    if not owned(parent, stat.S_ISDIR):
        return False
    state = (parent / "stat").read_text().rsplit(")", 1)[1].split()
    if state[1] != "1" or b"--user" not in (parent / "cmdline").read_bytes().split(b"\0"):
        return False
    executable = (parent / "exe").stat()
    for path in (Path("/usr/lib/systemd/systemd"), Path("/lib/systemd/systemd")):
        try:
            installed = path.stat()
        except OSError:
            continue
        if installed.st_uid == 0 and stat.S_ISREG(installed.st_mode) and not installed.st_mode & 0o022 and os.path.samestat(executable, installed):
            return True
    return False


def chrome_profiles(proc):
    args = (proc / "cmdline").read_bytes().split(b"\0")
    paths = []
    for index, arg in enumerate(args[:-1]):
        if arg.startswith(b"--user-data-dir="):
            paths.append(arg.split(b"=", 1)[1])
        elif arg == b"--user-data-dir":
            paths.append(args[index + 1])
    return [Path(os.path.normpath(os.fsdecode(path))) for path in paths]


def resolve_chrome_alias(proc, profile):
    parts = profile.parts
    if len(parts) < 5 or parts[:2] != ("/", "tmp") or parts[3] != "tmp" or not re.fullmatch(r"loginom-cli-[A-Za-z0-9]{6}", parts[2]):
        return profile
    if Path(os.readlink(proc / "exe")).name.removesuffix(" (deleted)") not in CHROME_EXECUTABLES:
        return profile
    namespace = proc / "root"
    alias = namespace / "tmp" / parts[2] / "tmp"
    directory = owned(alias.parent, stat.S_ISDIR)
    if not directory or directory.st_mode & 0o077 or not owned(alias, stat.S_ISLNK):
        raise ValueError("unverified CLI temporary alias")
    target = Path(os.readlink(alias))
    if not target.is_absolute() or target.resolve(strict=True) != target:
        raise ValueError("unverified CLI temporary target")
    # The service and Chrome may see different mounts at the same path.
    info = owned(target, stat.S_ISDIR)
    mounted = owned(namespace / target.relative_to("/"), stat.S_ISDIR)
    if not info or not mounted or not os.path.samestat(info, mounted):
        raise ValueError("CLI temporary target is not shared with the service")
    return target.joinpath(*parts[4:])


def chrome_profile(proc, runs):
    profiles = chrome_profiles(proc)
    if len(profiles) != 1:
        return None
    requested = profiles[0]
    profile = resolve_chrome_alias(proc, requested)
    tmp = profile.parent
    if tmp == runs or not tmp.is_relative_to(runs) or not re.fullmatch(r"lbw[A-Za-z0-9]{6}", profile.name):
        return None
    parts = tmp.relative_to(runs).parts
    directory = runs / parts[0]
    if not owned(directory, stat.S_ISDIR):
        return None
    if requested == profile:
        if len(parts) != 2 or parts[1] != "tmp":
            return None
    else:
        if len(parts) != 5 or parts[2:] != ("profile", "cache", "tmp"):
            return None
        marker = read_json(tmp.parent.parent / "cli-profile.json")
        if marker.get("format") != "loginom-cli" or marker.get("version") != 1:
            return None
    info = owned(profile, stat.S_ISDIR)
    if not info or profile.resolve() != profile:
        return None
    mounted = owned(proc / "root" / profile.relative_to("/"), stat.S_ISDIR)
    if not mounted or not os.path.samestat(info, mounted):
        return None
    env = (proc / "environ").read_bytes().split(b"\0")
    if b"TMPDIR=" + os.fsencode(requested.parent) not in env:
        return None
    return profile if finished_run(directory) else None


def rotate_log(log, dry_run):
    rotated = log.with_name("multica.log.1")
    if os.path.lexists(rotated) and not owned(rotated, stat.S_ISREG):
        return
    try:
        fd = open_regular(log, os.O_RDONLY if dry_run else os.O_RDWR)
    except (OSError, ValueError):
        return
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        before = os.fstat(fd)
        if before.st_size <= 50 * 1024**2:
            return
        if dry_run:
            print(f"[dry-run] rotate {log}")
            return
        copy_fd, copy_path = tempfile.mkstemp(dir=log.parent, prefix=".multica.log.")
        try:
            subprocess.run(["cp", "--sparse=always", "--", f"/proc/self/fd/{fd}", copy_path], pass_fds=(fd,), check=True)
            os.fsync(copy_fd)
            if os.fstat(fd).st_size != before.st_size or not os.path.samestat(log.lstat(), before):
                return
            # Keep the writer's O_APPEND file descriptor pointing at the live log.
            os.replace(copy_path, rotated)
            os.ftruncate(fd, 0)
        finally:
            os.close(copy_fd)
            Path(copy_path).unlink(missing_ok=True)
        print(f"rotate {log}")
    finally:
        os.close(fd)


def prune_builds(root, dry_run):
    home = root / "home"
    cache = home / ".cache/loginom-run-check" / socket.gethostname()
    completed, abandoned = [], []
    cutoff = time.time() - 7 * DAY
    for directory in directories(cache):
        if not re.fullmatch(r"[0-9a-f]{40}", directory.name):
            continue
        stamp = build_stamp(directory)
        if stamp is not None:
            completed.append((stamp, directory))
        elif abandoned_build(directory, cutoff):
            abandoned.append((None, directory))

    candidates = sorted(completed, reverse=True)[3:] + abandoned
    if not candidates or run_checks_active(home):
        return
    for stamp, directory in candidates:
        # Keep prepare.lock linked so waiters opening it always coordinate on the same inode.
        with idle_lock(directory / "prepare.lock") as locked:
            if not locked or build_stamp(directory) != stamp:
                continue
            if stamp is None and not abandoned_build(directory, cutoff):
                continue
            if run_checks_active(home):
                return
            cli = directory / "cli"
            if remove_source(root / "repo", directory / "source", directory.name, dry_run) and owned(cli, stat.S_ISDIR):
                remove(cli, dry_run)


def abandoned_build(directory, cutoff):
    parent = owned(directory, stat.S_ISDIR)
    marker = owned(directory / "prepare.lock", stat.S_ISREG)
    if not parent or not marker or max(parent.st_mtime, marker.st_mtime) >= cutoff:
        return False
    source, cli = directory / "source", directory / "cli"
    manifest = cli / "cli-manifest.json"
    has_payload = False
    for path, kind in ((source, stat.S_ISDIR), (cli, stat.S_ISDIR), (manifest, stat.S_ISREG)):
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            return False
        if info.st_uid != os.geteuid() or not kind(info.st_mode) or info.st_mtime >= cutoff:
            return False
        has_payload |= path != manifest
    return has_payload


def build_stamp(directory):
    cli = directory / "cli"
    if not owned(cli, stat.S_ISDIR):
        return None
    manifest = cli / "cli-manifest.json"
    info = owned(manifest, stat.S_ISREG)
    if info:
        metadata = read_json(manifest).get("metadata")
        if isinstance(metadata, dict) and metadata.get("sourceCommit") == directory.name and metadata.get("sourceDirty") is False:
            return info.st_mtime_ns
    return None

def run_checks_active(home):
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal() or not owned(proc, stat.S_ISDIR):
            continue
        try:
            args = (proc / "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue
        script = args[0]
        if os.path.basename(script).startswith(b"python"):
            script = next((arg for arg in args[1:] if not arg.startswith(b"-")), b"")
        if os.path.basename(script) != b"run-check.py":
            continue
        try:
            env = (proc / "environ").read_bytes().split(b"\0")
        except FileNotFoundError:
            continue
        except OSError:
            return True
        home_arg = next((value[5:] for value in env if value.startswith(b"HOME=")), None)
        if home_arg is None or Path(os.fsdecode(home_arg)).resolve() == home:
            return True
    return False


def remove_source(repo, source, sha, dry_run):
    if not os.path.lexists(source):
        return True
    if not owned(source, stat.S_ISDIR) or not service_clone(repo):
        return False
    listed = git(repo, "worktree", "list", "--porcelain")
    if listed.returncode or not any(
        record.startswith(f"worktree {source}\nHEAD {sha}\n".encode()) and b"\nlocked" not in record
        for record in listed.stdout.split(b"\n\n")
    ):
        return False
    changes = git(source, "status", "--porcelain", "--untracked-files=all")
    if changes.returncode or changes.stdout:
        return False
    if dry_run:
        print(f"[dry-run] git worktree remove {source}")
        return True
    result = git(repo, "worktree", "remove", str(source))
    if result.returncode:
        print(f"could not remove worktree {source}", file=sys.stderr)
        return False
    print(f"git worktree remove {source}")
    return True


def service_clone(repo):
    return owned(repo, stat.S_ISDIR) and owned(repo / ".git", stat.S_ISDIR) and not os.path.lexists(repo / ".git/commondir")


def prune_worktrees(repo, dry_run):
    if not service_clone(repo) or not owned(repo / ".git/worktrees", stat.S_ISDIR):
        return
    flags = ["--dry-run"] if dry_run else []
    result = git(repo, "worktree", "prune", "--verbose", *flags)
    if result.returncode:
        print(f"git worktree prune failed in {repo}", file=sys.stderr)
    else:
        for line in (result.stdout + result.stderr).decode(errors="replace").splitlines():
            print(f"{'[dry-run] ' if dry_run else ''}{line}")


def git(directory, *args):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    return subprocess.run(
        ["git", "--no-optional-locks", "-c", "core.quotePath=false", "-C", str(directory), *args],
        capture_output=True,
        env=env,
    )


def finished_run(directory):
    if read_json(directory / "request.json").get("out") != str(directory):
        return None
    pid = read_json(directory / "worker.json").get("pid")
    if type(pid) is not int or not 0 < pid < 2**31 or Path(f"/proc/{pid}").exists():
        return None
    finished = read_json(directory / "results.json").get("finished")
    return finished if type(finished) in (float, int) and 0 < finished <= time.time() else None


def owned(path, kind):
    try:
        info = path.lstat()
        return info if info.st_uid == os.geteuid() and kind(info.st_mode) else None
    except OSError:
        return None


def directories(path):
    if owned(path, stat.S_ISDIR) and path.resolve() == path:
        yield from (child for child in path.iterdir() if owned(child, stat.S_ISDIR))


def open_regular(path, flags=os.O_RDONLY):
    fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
        os.close(fd)
        raise ValueError(f"not a service-owned regular file: {path}")
    return fd


@contextmanager
def idle_lock(path):
    try:
        fd = open_regular(path)
    except (OSError, ValueError):
        yield False
        return
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            acquired = os.path.samestat(path.lstat(), os.fstat(fd))
        except OSError:
            acquired = False
        yield acquired
    finally:
        os.close(fd)


def read_json(path):
    try:
        with os.fdopen(open_regular(path), "rb") as file:
            data = json.load(file)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def remove(path, dry_run):
    print(f"{'[dry-run] ' if dry_run else ''}remove {path}")
    if not dry_run:
        shutil.rmtree(path)


sys.exit(main())
PY

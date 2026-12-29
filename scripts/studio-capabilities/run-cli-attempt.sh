#!/usr/bin/env bash
exec python3 /dev/fd/3 "$@" 3<<'PY'
import ctypes
import fcntl
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack

ALLOWED_ENV_KEYS = frozenset({
    "PATH", "HOME", "USER", "LOGNAME", "SHELL",
    "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
    "http_proxy", "https_proxy", "all_proxy", "no_proxy",
    "NODE_USE_ENV_PROXY",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE",
    "DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR",
    "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP",
    "PLAYWRIGHT_BROWSERS_PATH",
    "STUDIO_CONFIG", "STUDIO_QA_DIRECTORY", "STUDIO_XSD_PATH", "STUDIO_XSD_SECOND_PATH", "STUDIO_XSD_THIRD_PATH", "STUDIO_REST_QA_CERT_PATH", "STUDIO_REST_QA_KEY_PATH", "STUDIO_REST_QA_STOPPED_URL",
    "CHART_LIVE_SAVE_REOPEN", "TABLE_MANAGE_SAVE_REOPEN",
})
ALLOWED_ENV_PREFIXES = ("LOGINOM_AI_AGENT_", "LOGINOM_DOCK_")
RESERVED_ISOLATION_KEYS = frozenset({
    "ATTEMPT_DIR", "LOGINOM_AI_AGENT_CLI_PROFILE",
    "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME",
})
ENV_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
LAB_LGP_RE = re.compile(r"(?i)[^/\s\"']*lab-\d+[^/\s\"']*\.lgp(?![A-Za-z0-9_-])")
USAGE = "usage: run-cli-attempt.sh <lock-dir> <timeout-sec> [--pass-env NAME]... -- <command...>"


def parse_args(argv):
    if len(argv) < 5 or not argv[2].isascii() or not argv[2].isdecimal() or int(argv[2]) < 1:
        print(USAGE, file=sys.stderr)
        return None
    idx = 3
    pass_env = set()
    while idx < len(argv) and argv[idx] != "--":
        if argv[idx] != "--pass-env" or idx + 1 >= len(argv):
            print(USAGE, file=sys.stderr)
            return None
        name = argv[idx + 1]
        if not ENV_NAME_RE.fullmatch(name):
            print(f"invalid --pass-env name: {name}", file=sys.stderr)
            return None
        if name.upper().startswith("MULTICA_") or name in RESERVED_ISOLATION_KEYS:
            print(f"forbidden --pass-env name: {name}", file=sys.stderr)
            return None
        pass_env.add(name)
        idx += 2
    if idx >= len(argv) or argv[idx] != "--" or idx + 1 >= len(argv):
        print(USAGE, file=sys.stderr)
        return None
    return Path(argv[1]).resolve(), int(argv[2]), frozenset(pass_env), argv[idx + 1:]


def _points_to_forbidden_studio_config(value, forbidden_root):
    normalized = value.replace("\\", "/")
    if ".config/loginom-studio" in normalized:
        return True
    if not value or "\x00" in value:
        return False
    candidates = []
    if not value.startswith("-"):
        candidates.append(value)
    if "=" in value:
        rhs = value.split("=", 1)[1]
        if len(rhs) >= 2 and rhs[0] == rhs[-1] and rhs[0] in ("'", '"'):
            rhs = rhs[1:-1]
        if rhs:
            candidates.append(rhs)
    for candidate in candidates:
        try:
            resolved = Path(candidate).expanduser().resolve()
        except (OSError, RuntimeError, ValueError):
            continue
        if resolved == forbidden_root or resolved.is_relative_to(forbidden_root):
            return True
    return False


def validate_hygiene(command_args, source_env, pass_env=()):
    home = Path(source_env.get("HOME") or Path.home()).expanduser().resolve()
    forbidden_root = home / ".config" / "loginom-studio"
    studio_config = source_env.get("STUDIO_CONFIG")
    if studio_config is not None and _points_to_forbidden_studio_config(studio_config, forbidden_root):
        print("forbidden STUDIO_CONFIG path under $HOME/.config/loginom-studio", file=sys.stderr)
        return False
    for name in sorted(pass_env):
        value = source_env.get(name)
        if value is not None and _points_to_forbidden_studio_config(value, forbidden_root):
            print(f"forbidden --pass-env {name} path under $HOME/.config/loginom-studio", file=sys.stderr)
            return False
    for arg in command_args:
        if LAB_LGP_RE.search(arg):
            print("forbidden LAB-* .lgp filename in QA command arguments; use a neutral name", file=sys.stderr)
            return False
        if _points_to_forbidden_studio_config(arg, forbidden_root):
            print("forbidden path under $HOME/.config/loginom-studio in QA command arguments", file=sys.stderr)
            return False
    return True


def build_child_env(source_env, pass_env, attempt):
    env = {
        key: value
        for key, value in source_env.items()
        if not key.upper().startswith("MULTICA_")
        and key not in RESERVED_ISOLATION_KEYS
        and (key in ALLOWED_ENV_KEYS or key.startswith(ALLOWED_ENV_PREFIXES) or key in pass_env)
    }
    env["ATTEMPT_DIR"] = attempt
    env["LOGINOM_AI_AGENT_CLI_PROFILE"] = str(Path(attempt) / "cli-profile")
    for key, name in (("TMPDIR", "tmp"), ("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"), ("XDG_CACHE_HOME", "cache")):
        directory = Path(attempt) / name
        directory.mkdir()
        env[key] = str(directory)
    return env


def parse_slots(source_env):
    raw = source_env.get("STUDIO_ATTEMPT_SLOTS", "2")
    if not raw.isascii() or not raw.isdecimal() or not (1 <= int(raw) <= 8):
        print(f"invalid STUDIO_ATTEMPT_SLOTS: {raw}", file=sys.stderr)
        return None
    return int(raw)


def main():
    parsed = parse_args(sys.argv)
    if parsed is None:
        return 2
    root, timeout, pass_env, command_args = parsed
    if not validate_hygiene(command_args, os.environ, pass_env):
        return 2
    slot_count = parse_slots(os.environ)
    if slot_count is None:
        return 2
    interrupted = 0

    def interrupt(signum, _frame):
        nonlocal interrupted
        interrupted = signum

    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, interrupt)

    (root / "locks").mkdir(parents=True, exist_ok=True)
    (root / "attempts").mkdir(exist_ok=True)
    with ExitStack() as stack:
        slots = [stack.enter_context((root / "locks" / f"slot-{n}.lock").open("a")) for n in range(1, slot_count + 1)]
        while not interrupted:
            for slot in slots:
                try:
                    fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                if not interrupted:
                    with tempfile.TemporaryDirectory(prefix="run-", dir=root / "attempts") as attempt:
                        status = run_attempt(attempt, timeout, pass_env, command_args, lambda: interrupted)
                    return 128 + interrupted if interrupted else status
                break
            if not interrupted:
                time.sleep(0.05)
    return 128 + interrupted


def run_attempt(attempt, timeout, pass_env, command_args, interrupted):
    env = build_child_env(os.environ, pass_env, attempt)
    try:
        pressure = Path("/proc/pressure/io").read_text().splitlines()
    except OSError:
        pressure = []
    if pressure:
        print("io-pressure-start:", " ".join(pressure), file=sys.stderr)

    # PR_SET_CHILD_SUBREAPER makes detached orphans reparent here instead of PID 1.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        errno = ctypes.get_errno()
        raise OSError(errno, os.strerror(errno))
    if interrupted():
        return 128 + interrupted()
    try:
        child = subprocess.Popen(command_args, env=env, start_new_session=True)
    except FileNotFoundError as error:
        print(error, file=sys.stderr)
        return 127
    except PermissionError as error:
        print(error, file=sys.stderr)
        return 126

    deadline = time.monotonic() + timeout
    expired = False
    try:
        while not interrupted():
            # Keep the leader PID reserved until its process group has been cleaned up.
            if os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT):
                break
            if time.monotonic() >= deadline:
                expired = True
                break
            time.sleep(0.05)
    finally:
        signal_pid(os.killpg, child.pid, signal.SIGTERM)
        if interrupted() or expired:
            time.sleep(0.25)
        signal_pid(os.killpg, child.pid, signal.SIGKILL)
        reap_descendants(child)
    if interrupted():
        return 128 + interrupted()
    if expired:
        return 124
    # The command was waitable before cleanup began.
    status = child.poll()
    return status if status >= 0 else 128 - status


def reap_descendants(child):
    deadline = time.monotonic() + 10
    children = Path(f"/proc/self/task/{os.getpid()}/children")
    signaled = set()
    while True:
        expired = time.monotonic() >= deadline
        if not expired:
            try:
                exited = os.waitid(os.P_ALL, 0, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            except ChildProcessError:
                return
            if exited:
                if exited.si_pid == child.pid and child.returncode is None:
                    child.poll()
                else:
                    os.waitpid(exited.si_pid, 0)
                signaled.discard(exited.si_pid)
                continue
        pending = set()
        if children is not None:
            try:
                # Adopted child PIDs cannot be reused until we reap them.
                pending = {int(pid) for pid in children.read_text().split()}
            except OSError as error:
                print(f"cleanup could not read child PIDs: {error}", file=sys.stderr)
                children = None
        if expired:
            remaining = "unknown" if children is None else " ".join(map(str, sorted(pending))) or "none observed"
            print(f"cleanup deadline reached; remaining PIDs: {remaining}", file=sys.stderr)
            return
        for pid in pending - signaled:
            signal_pid(os.kill, pid, signal.SIGKILL)
        signaled.update(pending)
        time.sleep(0.02)


def signal_pid(send, pid, signum):
    try:
        send(pid, signum)
    except ProcessLookupError:
        pass
    except PermissionError as error:
        print(f"cleanup could not send signal {signum} to {pid}: {error}", file=sys.stderr)


sys.exit(main())
PY

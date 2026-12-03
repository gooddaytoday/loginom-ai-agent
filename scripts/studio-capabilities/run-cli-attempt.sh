#!/usr/bin/env bash
exec python3 /dev/fd/3 "$@" 3<<'PY'
import ctypes
import fcntl
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack


def main():
    if len(sys.argv) < 5 or sys.argv[3] != "--" or not sys.argv[2].isascii() or not sys.argv[2].isdecimal() or int(sys.argv[2]) < 1:
        print("usage: run-cli-attempt.sh <lock-dir> <timeout-sec> -- <command...>", file=sys.stderr)
        return 2
    root = Path(sys.argv[1]).resolve()
    timeout = int(sys.argv[2])
    interrupted = 0

    def interrupt(signum, _frame):
        nonlocal interrupted
        interrupted = signum

    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, interrupt)

    (root / "locks").mkdir(parents=True, exist_ok=True)
    (root / "attempts").mkdir(exist_ok=True)
    with ExitStack() as stack:
        slots = [stack.enter_context((root / "locks" / f"slot-{n}.lock").open("a")) for n in (1, 2)]
        while not interrupted:
            for slot in slots:
                try:
                    fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                if not interrupted:
                    with tempfile.TemporaryDirectory(prefix="run-", dir=root / "attempts") as attempt:
                        status = run_attempt(attempt, timeout, lambda: interrupted)
                    return 128 + interrupted if interrupted else status
                break
            if not interrupted:
                time.sleep(0.05)
    return 128 + interrupted


def run_attempt(attempt, timeout, interrupted):
    env = dict(os.environ, ATTEMPT_DIR=attempt, LOGINOM_AI_AGENT_CLI_PROFILE=str(Path(attempt) / "cli-profile"))
    for key, name in (("TMPDIR", "tmp"), ("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"), ("XDG_CACHE_HOME", "cache")):
        directory = Path(attempt) / name
        directory.mkdir()
        env[key] = str(directory)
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
        child = subprocess.Popen(sys.argv[4:], env=env, start_new_session=True)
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

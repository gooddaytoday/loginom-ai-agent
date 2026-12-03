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
        status = child.wait()
        reap_descendants()
    if expired:
        return 124
    return status if status >= 0 else 128 - status


def reap_descendants():
    children = Path(f"/proc/self/task/{os.getpid()}/children")
    while True:
        try:
            reaped, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if not reaped:
            # Only our adopted children are listed, and their PIDs cannot be reused until we reap them.
            for pid in children.read_text().split():
                signal_pid(os.kill, int(pid), signal.SIGKILL)
            time.sleep(0.02)


def signal_pid(send, pid, signum):
    try:
        send(pid, signum)
    except ProcessLookupError:
        pass


sys.exit(main())
PY

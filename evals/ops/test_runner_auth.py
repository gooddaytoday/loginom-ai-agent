import json
import os
from pathlib import Path
import pty
import select
import signal
import subprocess
import tempfile
import unittest


RUNNER_AUTH = Path(__file__).with_name("runner-auth")
APP_SERVER = ("--", "app-server", "--listen", "stdio://")


class RunnerAuthTest(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).parents[2]
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ.get("RUNNER_AUTH_TEST_TMP", root))
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.registry = self.root / "registry.json"
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.env = {**os.environ, "RUNNER_AUTH_REGISTRY": str(self.registry)}

    def runtime(self, identifier, *, login=True):
        home = self.root / identifier
        home.mkdir(mode=0o700)
        if login:
            auth = home / "auth.json"
            auth.write_text('{"auth_mode":"chatgpt","tokens":{"account_id":"test-account","refresh_token":"fixture-secret"}}')
            auth.chmod(0o600)
        return {
            "id": identifier, "binding": "writers", "account": "team",
            "role": "runtime", "uid": os.getuid(), "family": identifier,
            "store": str(home), "kind": "codex",
            "principal": "test-account",
            "probe": ["/usr/bin/python3", "-c",
                      "import sys; assert sys.argv[1:] == ['-c', 'cli_auth_credentials_store=\"file\"']; print('Logged in using ChatGPT')"],
            "launch": ["/usr/bin/python3", "-c", "import sys; print(sys.argv[1])", identifier],
        }

    def configure(self, *profiles):
        self.registry.write_text(json.dumps({"state": str(self.state), "profiles": profiles}))
        self.registry.chmod(0o600)

    def start(self, *args, **kwargs):
        return subprocess.Popen(
            ["/usr/bin/python3", str(RUNNER_AUTH), *args],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            env=self.env,
            **kwargs,
        )

    def call(self, *args):
        child = self.start(*args)
        out, err = child.communicate(timeout=10)
        return child.returncode, out, err

    def test_run_uses_first_compatible_existing_profile(self):
        self.configure(self.runtime("preferred", login=False), self.runtime("already-authorized"))
        code, out, err = self.call("run", "--role", "runtime", "--binding", "writers", *APP_SERVER)
        self.assertEqual((code, out, err), (0, "already-authorized\n", ""))

    def test_second_job_gets_independent_profile_while_first_is_running(self):
        primary = self.runtime("primary")
        primary["launch"] = ["/usr/bin/python3", "-c",
                             "import time; print('started', flush=True); time.sleep(20)"]
        self.configure(primary, self.runtime("secondary"))
        args = ("run", "--role", "runtime", "--binding", "writers", *APP_SERVER)
        first = self.start(*args)
        try:
            self.assertEqual(first.stdout.readline(), "started\n")
            code, out, err = self.call(*args)
            self.assertEqual((code, out, err), (0, "secondary\n", ""))
            code, out, err = self.call("check", "--role", "runtime", "--binding", "writers",
                                       "--expect-store", primary["store"])
            self.assertNotRegex(err, r"(?i)(authorization|auth|api[_-]?key|token|secret|password)(\s*[:=]\s*)([^\s,;]+)")
            self.assertEqual((code, out, err), (75, "", "runner-auth (busy)\n"))
        finally:
            first.send_signal(signal.SIGTERM)
            first.communicate(timeout=10)
        self.assertEqual(first.returncode, 143)

    def test_invalid_cli_status_never_converts_to_missing_login(self):
        primary = self.runtime("primary")
        primary["probe"] = ["/usr/bin/sh", "-c", "echo 'fixture-secret network error' >&2; exit 1"]
        self.configure(primary)
        self.assertEqual(self.call("check", "--binding", "writers"), (75, "", "runner-auth (unverified)\n"))
        self.assertEqual(self.call("list"), (0, '{"profiles": [{"id": "primary", "role": "runtime", "account": "team", "status": "unverified"}]}\n', ""))

    def test_unknown_workspace_is_rejected(self):
        primary = self.runtime("primary")
        primary["principal"] = "unrelated-account"
        self.configure(primary)
        self.assertEqual(self.call("run", "--binding", "writers", *APP_SERVER), (2, "", "runner-auth (blocked)\n"))

    def test_manual_login_is_never_run_without_a_terminal(self):
        primary = self.runtime("primary", login=False)
        primary["enroll"] = ["/usr/bin/printf", "a device code would be shown here"]
        self.configure(primary)
        self.assertEqual(self.call("enroll", "--binding", "writers"), (2, "", "runner-auth (terminal_required)\n"))

    def test_two_requests_get_one_foreground_login(self):
        primary = self.runtime("primary", login=False)
        primary["enroll"] = ["/usr/bin/python3", "-c", "print('confirm', flush=True); input()"]
        self.configure(primary)
        args = [str(RUNNER_AUTH), "enroll", "--binding", "writers"]
        master, slave = pty.openpty()
        try:
            first = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave, env=self.env)
            try:
                self.assertEqual(select.select([master], [], [], 5)[0], [master])
                self.assertIn(b"confirm", os.read(master, 4096))
                second = subprocess.run(args, stdin=slave, stdout=slave, stderr=slave, env=self.env, timeout=5)
                self.assertEqual(second.returncode, 75)
                self.assertEqual(select.select([master], [], [], 5)[0], [master])
                self.assertIn(b"enrolling", os.read(master, 4096))
            finally:
                first.terminate()
                first.wait(timeout=5)
        finally:
            os.close(slave)
            os.close(master)

    def test_multica_retains_task_home_with_selected_store(self):
        primary = self.runtime("primary", login=False)
        secondary = self.runtime("secondary")
        task_root = self.root / "multica"
        home = task_root / "workspace" / "task" / "codex-home"
        for directory in (task_root, home.parent.parent, home.parent, home):
            directory.mkdir(mode=0o700)
        target = home / "auth.json"
        target.symlink_to(Path(primary["store"]) / "auth.json")
        launch = ["/usr/bin/python3", "-c",
                  "import os; from pathlib import Path; print(Path(os.environ['CODEX_HOME']).name)"]
        for item in (primary, secondary):
            item.update(taskRoot=str(task_root), taskSource=primary["store"], taskFallback=True, launch=launch)
        self.configure(primary, secondary)
        self.env["CODEX_HOME"] = str(home)
        self.assertEqual(self.call("run", "--binding", "writers", "--", "app-server", "--listen", "stdio://"),
                         (0, "codex-home\n", ""))
        self.assertEqual(target.resolve(), Path(secondary["store"]) / "auth.json")


if __name__ == "__main__":
    unittest.main()

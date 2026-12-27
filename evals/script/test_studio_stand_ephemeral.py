"""Unit tests for studio-stand-ephemeral.py."""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parent / "studio-stand-ephemeral.py"
SPEC = importlib.util.spec_from_file_location("studio_stand_ephemeral", SCRIPT_PATH)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
sys.modules["studio_stand_ephemeral"] = MOD
SPEC.loader.exec_module(MOD)


class FakeRunner:
    def __init__(self, *, fail_on: str | None = None, mount_leak: bool = False, bad_label: bool = False) -> None:
        self.calls: list[list[str]] = []
        self.fail_on = fail_on
        self.mount_leak = mount_leak
        self.bad_label = bad_label

    def run(self, args: list[str], *, check: bool = True, input_bytes: bytes | None = None, env=None) -> str:
        self.calls.append(list(args))
        joined = " ".join(args)
        if self.fail_on and self.fail_on in joined:
            raise MOD.StandError(f"forced failure on {self.fail_on}")
        if args[:3] == ["docker", "network", "ls"]:
            return "net1\n"
        if args[:3] == ["docker", "network", "inspect"]:
            if len(args) > 3 and args[3].startswith(MOD.EPHEMERAL_PREFIX):
                return json.dumps([{"Labels": {MOD.LABEL_MANAGED: "false" if self.bad_label else "true", MOD.LABEL_RUN_ID: "demo-1"}}])
            return "10.249.10.0/24 "
        if args[:2] == ["ip", "-4"]:
            return "10.249.11.0/24 dev eth0\n"
        if args[:2] == ["docker", "inspect"]:
            cname = args[2]
            return json.dumps([{
                "Id": "a" * 64,
                "Name": "/" + cname,
                "Mounts": [{"Source": "/bad"}] if self.mount_leak else [],
                "Config": {"Labels": {MOD.LABEL_MANAGED: "false" if self.bad_label else "true", MOD.LABEL_RUN_ID: "demo-1"}},
            }])
        if args[:2] == ["docker", "exec"] and "/proc/net/tcp" in joined:
            return "0: 00000000:1F90 00000000:0000 0A\n"
        if args[:2] == ["docker", "exec"] and "Users.cfg" in joined:
            return '<Users><Item Name="qa_designer" Password="HASH_MUST_NOT_APPEAR" IsDesigner="true" IsViewer="true"/></Users>'
        if args[:2] == ["docker", "exec"] and "Settings.cfg" in joined:
            return "<Settings/>"
        if args[:2] == ["docker", "exec"] and "SharedDirectories.cfg" in joined:
            return "<SharedDirectories/>"
        if args[:2] == ["docker", "exec"] and "find /workdir/UserStorage" in joined:
            return "/workdir/UserStorage/qa_designer/packages/a.lgp\t" + "b" * 64 + "\t12\n"
        return ""

    def http_get_status(self, url: str, timeout: int = 5) -> int:
        return 200

    def ws_upgrade_ok(self, port: int, timeout: int = 5) -> bool:
        return True


class TestStudioStandEphemeral(unittest.TestCase):
    def test_validate_port_and_run_id(self) -> None:
        for bad_port in (80, 18500, 18530, 18609, 18650, 32768):
            with self.assertRaises(MOD.StandError):
                MOD.validate_port(bad_port)
        self.assertEqual(MOD.validate_port(18610), 18610)
        self.assertEqual(MOD.validate_port(18649), 18649)
        for bad_id in ("", "Bad_ID", "-start", "a", "x" * 40):
            with self.assertRaises(MOD.StandError):
                MOD.validate_run_id(bad_id)

    def test_up_uses_free_subnet_no_mounts_and_aliases(self) -> None:
        runner = FakeRunner()
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state"
            res = MOD.cmd_up(runner, run_id="demo-1", port=18610, state_dir=state, provision_users=False)
            self.assertEqual(res["status"], "ready")
            self.assertEqual(res["subnet"], "10.249.12.0/24")
            create_cmd = next(c for c in runner.calls if c[:2] == ["docker", "create"])
            self.assertIn("server", create_cmd)
            self.assertIn("loginom-server-7.4.2-test", create_cmd)
            self.assertNotIn("-v", create_cmd)
            self.assertNotIn("--volume", create_cmd)
            self.assertNotIn("--mount", create_cmd)
            run_http = next(c for c in runner.calls if c[:3] == ["docker", "run", "-d"])
            self.assertIn("127.0.0.1:18610:80", run_http)
            self.assertNotIn("-v", run_http)
            self.assertNotIn("--mount", run_http)
            meta = json.loads((state / "stand.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["port"], 18610)
            self.assertNotIn("password", json.dumps(meta).lower())

    def test_up_rolls_back_on_failure(self) -> None:
        runner = FakeRunner(fail_on="docker start")
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state"
            with self.assertRaises(MOD.StandError):
                MOD.cmd_up(runner, run_id="demo-1", port=18610, state_dir=state, provision_users=False)
            self.assertTrue(any(c[:3] == ["docker", "rm", "-f"] for c in runner.calls))
            self.assertTrue(any(c[:3] == ["docker", "network", "rm"] for c in runner.calls))

    def test_teardown_refuses_unlabeled_container(self) -> None:
        runner = FakeRunner(bad_label=True)
        with self.assertRaises(MOD.StandError):
            MOD.cmd_teardown(runner, state_dir=None, run_id="demo-1")

    def test_inspect_redacts_passwords_and_detects_changed_lgp(self) -> None:
        runner = FakeRunner()
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state"
            state.mkdir()
            (state / "stand.json").write_text(json.dumps({
                "run_id": "demo-1",
                "port": 18610,
                "url": "http://127.0.0.1:18610/app/",
                "server_container": "loginom-studio-qa-ephemeral-demo-1-server",
            }))
            (state / "seed-manifest.json").write_text(json.dumps({
                "files": [{"container_path": "/workdir/UserStorage/qa_designer/packages/a.lgp", "sha256": "c" * 64}],
            }))
            out = Path(tmp) / "inspect.json"
            res = MOD.cmd_inspect(runner, state_dir=state, output=out, include_scheduler=False)
            self.assertFalse(res["all_unchanged"])
            raw = out.read_text(encoding="utf-8")
            self.assertNotIn("HASH_MUST_NOT_APPEAR", raw)
            parsed = json.loads(raw)
            self.assertEqual(parsed["users"][0]["name"], "qa_designer")
            self.assertTrue(parsed["users"][0]["has_password"])
            self.assertEqual(parsed["seed_comparison"]["changed_files"], ["/workdir/UserStorage/qa_designer/packages/a.lgp"])


if __name__ == "__main__":
    unittest.main()

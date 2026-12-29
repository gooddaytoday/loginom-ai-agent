"""Unit tests for studio-stand-ephemeral.py."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parent / "studio-stand-ephemeral.py"
SPEC = importlib.util.spec_from_file_location("studio_stand_ephemeral", SCRIPT_PATH)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
sys.modules["studio_stand_ephemeral"] = MOD
SPEC.loader.exec_module(MOD)


class FakeRunner:
    def __init__(
        self, *, fail_on: str | None = None, mount_leak: bool = False, bad_label: bool = False,
        server_state: str = "running 0",
    ) -> None:
        self.calls: list[list[str]] = []
        self.fail_on = fail_on
        self.mount_leak = mount_leak
        self.bad_label = bad_label
        self.server_state = server_state
        self.copy_archives: list[tuple[int, bytes]] = []

    def run(self, args: list[str], *, check: bool = True, input_bytes: bytes | None = None, env=None) -> str:
        self.calls.append(list(args))
        if args[:3] == ["docker", "cp", "-"] and input_bytes is not None:
            self.copy_archives.append((len(self.calls) - 1, input_bytes))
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
            if args[2] == "--format":
                return self.server_state + "\n"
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
            self.assertFalse((state / "stand-pending.json").exists())
            self.assertNotIn("password", json.dumps(meta).lower())

    def test_keyboard_interrupt_during_readiness_rolls_back(self) -> None:
        class InterruptedRunner(FakeRunner):
            def http_get_status(self, url, timeout=5):
                raise KeyboardInterrupt

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            runner = InterruptedRunner()
            with self.assertRaises(KeyboardInterrupt):
                MOD.cmd_up(runner, run_id="demo-1", port=18610, state_dir=state, provision_users=False)
            names = MOD.stand_names("demo-1")
            for name in (names["http"], names["server"]):
                self.assertIn(["docker", "rm", "-f", name], runner.calls)
            self.assertIn(["docker", "network", "rm", names["network"]], runner.calls)
            self.assertFalse((state / "stand-pending.json").exists())
            self.assertEqual(MOD.cmd_teardown(runner, state_dir=state, run_id=None)["status"], "noop")

    def test_teardown_recovers_after_up_dies_before_stand_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            proc = subprocess.run([sys.executable, "-c", """
import os
import sys
from pathlib import Path
from test_studio_stand_ephemeral import FakeRunner, MOD

class KilledRunner(FakeRunner):
    def http_get_status(self, url, timeout=5):
        os._exit(137)

MOD.cmd_up(KilledRunner(), run_id="demo-1", port=18610, state_dir=Path(sys.argv[1]), provision_users=False)
""", str(state)], cwd=SCRIPT_PATH.parent, check=False)
            self.assertEqual(proc.returncode, 137)
            self.assertFalse((state / "stand.json").exists())
            runner = FakeRunner()
            result = MOD.cmd_teardown(runner, state_dir=state, run_id=None)
            names = MOD.stand_names("demo-1")
            self.assertEqual(result.get("removed_containers"), [names["http"], names["server"]])
            self.assertTrue(result["removed_network"])
            self.assertFalse((state / "stand-pending.json").exists())
            self.assertEqual(MOD.cmd_teardown(runner, state_dir=state, run_id=None)["status"], "noop")

    def test_up_prepares_common_directory_without_writing_an_unprovisioned_acl(self) -> None:
        runner = FakeRunner()
        server = MOD.stand_names("demo-1")["server"]
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            MOD.cmd_up(runner, run_id="demo-1", port=18625, state_dir=state, provision_users=False)
            meta = json.loads((state / "stand.json").read_text())

        self.assertNotIn("preseeded_shared_dir", meta)
        create = next(call for call in runner.calls if call[:2] == ["docker", "create"])
        self.assertIn("--user", create)
        user_index = create.index("--user")
        self.assertEqual(create[user_index + 1], f"{MOD.SERVER_UID}:{MOD.SERVER_GID}")
        start = runner.calls.index(["docker", "start", server])
        before_start = {}
        for index, archive in runner.copy_archives:
            if index < start:
                with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
                    before_start.update((member.name, member) for member in tar)
        directory = before_start["workdir/UserStorage/Common"]
        self.assertTrue(directory.isdir())
        self.assertEqual((directory.mode, directory.uid, directory.gid), (0o555, 0, 0))
        self.assertNotIn("workdir/SharedDirectories.cfg", before_start)

    def test_up_reports_exited_server_before_readiness_probes(self) -> None:
        runner = FakeRunner(server_state="exited 1")
        server = MOD.stand_names("demo-1")["server"]
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(MOD.StandError, rf"{server}.*status=exited.*exit=1"):
                MOD.cmd_up(runner, run_id="demo-1", port=18625, state_dir=Path(tmp), provision_users=False)

        self.assertNotIn(["docker", "exec", server, "cat", "/proc/net/tcp"], runner.calls)

    def test_up_rolls_back_on_failure(self) -> None:
        runner = FakeRunner(fail_on="docker start")
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state"
            with self.assertRaises(MOD.StandError):
                MOD.cmd_up(runner, run_id="demo-1", port=18610, state_dir=state, provision_users=False)
            self.assertTrue(any(c[:3] == ["docker", "rm", "-f"] for c in runner.calls))
            self.assertTrue(any(c[:3] == ["docker", "network", "rm"] for c in runner.calls))

    def test_rollback_skips_missing_http_and_removes_server_and_network(self) -> None:
        class PartialStandRunner(FakeRunner):
            def run(self, args, **kwargs):
                if args[:2] == ["docker", "inspect"] and args[2].endswith("-http"):
                    self.calls.append(args)
                    return "[]\n"
                return super().run(args, **kwargs)

        runner = PartialStandRunner(fail_on="docker start")
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(MOD.StandError, "forced failure on docker start"):
                MOD.cmd_up(runner, run_id="demo-1", port=18610, state_dir=Path(tmp), provision_users=False)
            names = MOD.stand_names("demo-1")
            self.assertIn(["docker", "rm", "-f", names["server"]], runner.calls)
            self.assertIn(["docker", "network", "rm", names["network"]], runner.calls)

    def test_teardown_accepts_missing_network(self) -> None:
        class NoNetworkRunner(FakeRunner):
            def run(self, args, **kwargs):
                if args[:3] == ["docker", "network", "inspect"]:
                    return "[]\n"
                return super().run(args, **kwargs)

        res = MOD.cmd_teardown(NoNetworkRunner(), state_dir=None, run_id="demo-1")
        self.assertFalse(res["removed_network"])
        self.assertEqual(len(res["removed_containers"]), 2)

    def test_up_reports_rollback_failure(self) -> None:
        runner = FakeRunner(fail_on="docker start", bad_label=True)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(MOD.StandError, "rollback failed.*refusing to remove"):
                MOD.cmd_up(runner, run_id="demo-1", port=18610, state_dir=Path(tmp), provision_users=False)

    def test_teardown_refuses_unlabeled_container(self) -> None:
        runner = FakeRunner(bad_label=True)
        with self.assertRaises(MOD.StandError):
            MOD.cmd_teardown(runner, state_dir=None, run_id="demo-1")

    def test_seed_s04_respects_the_package_relative_csv_path(self) -> None:
        class SeedRunner(FakeRunner):
            def __init__(self):
                super().__init__()
                self.files = {}

            def run(self, args, **kwargs):
                if args[:3] == ["docker", "cp", "-"]:
                    with tarfile.open(fileobj=io.BytesIO(kwargs["input_bytes"])) as tar:
                        for member in tar:
                            if member.isfile():
                                self.files[f"/workdir/{member.name}"] = tar.extractfile(member).read()
                    return ""
                if args[:2] == ["docker", "exec"] and args[3:5] == ["find", "/workdir/UserStorage"]:
                    return "\n".join(f"{p}\t{hashlib.sha256(data).hexdigest()}\t{len(data)}" for p, data in self.files.items())
                return super().run(args, **kwargs)

        runner = SeedRunner()
        task_dir = SCRIPT_PATH.parent.parent / "tasks" / "studio-functions" / "s04-table-layout"
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state / "stand.json").write_text(json.dumps({
                "server_container": "demo-server", "run_id": "demo-1", "port": 18610,
            }))
            MOD.cmd_seed(runner, state_dir=state, task_dir=task_dir)
            manifest = json.loads((state / "seed-manifest.json").read_text())
            package = Path(next(f["container_path"] for f in manifest["files"] if f["kind"] == "package"))
            with zipfile.ZipFile(io.BytesIO(runner.files[str(package)])) as archive:
                unit = ET.fromstring(archive.read("Unit_0/Unit.xml"))
            importer = next(element for element in unit.iter()
                            if element.attrib.get("FileName", "").endswith("sales_sample.csv"))
            self.assertEqual(importer.get("DecimalSeparator"), ".")
            expected = str(package.parent / importer.attrib["FileName"])
            self.assertIn(expected, list(runner.files))
            self.assertIn(expected, [f["container_path"] for f in manifest["files"]])

    def test_seed_s13_copies_read_only_package_into_preseeded_common_without_restart(self) -> None:
        package = b"fixture package"
        fixture_path = "UserStorage/Common/collab_ro.lgp"

        class SeedRunner(FakeRunner):
            def run(self, args, **kwargs):
                result = super().run(args, **kwargs)
                if args[3:5] == ["find", "/workdir/UserStorage"]:
                    return f"/workdir/{fixture_path}\t{hashlib.sha256(package).hexdigest()}\t{len(package)}\n"
                return result

        runner = SeedRunner()
        server = "demo-server"
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            task_dir = state / "s13-collaboration-ro"
            (task_dir / "fixtures").mkdir(parents=True)
            (task_dir / "fixtures" / "collab_ro.lgp").write_bytes(package)
            (state / "stand.json").write_text(json.dumps({
                "server_container": server, "run_id": "demo-1", "port": 18625,
                "preseeded_shared_dir": "Common",
            }))

            result = MOD.cmd_seed(runner, state_dir=state, task_dir=task_dir, shared_dir="Common")

        self.assertEqual(result["file_count"], 1)
        lifecycle_calls = [call for call in runner.calls if call[1] in {"stop", "start", "restart"}]
        self.assertEqual(lifecycle_calls, [])
        self.assertEqual(len(runner.copy_archives), 1)
        index, archive = runner.copy_archives[0]
        self.assertEqual(runner.calls[index], ["docker", "cp", "-", f"{server}:/workdir"])
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            self.assertEqual(tar.getnames(), [fixture_path])
            fixture = tar.getmember(fixture_path)
            self.assertEqual((fixture.mode, fixture.uid, fixture.gid), (0o444, 0, 0))
            self.assertEqual(tar.extractfile(fixture).read(), package)

    def test_seed_s13_defaults_to_personal_read_only_directory_without_restart(self) -> None:
        directory = "UserStorage/qa_designer/ro"
        fixture_path = f"{directory}/collab_ro.lgp"
        package = b"fixture package"

        class SeedRunner(FakeRunner):
            def run(self, args, **kwargs):
                result = super().run(args, **kwargs)
                if args[3:5] == ["find", "/workdir/UserStorage"]:
                    return f"/workdir/{fixture_path}\t{hashlib.sha256(package).hexdigest()}\t{len(package)}\n"
                return result

        runner = SeedRunner()
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            task_dir = state / "s13-collaboration-ro"
            (task_dir / "fixtures").mkdir(parents=True)
            (task_dir / "fixtures" / "collab_ro.lgp").write_bytes(package)
            (state / "stand.json").write_text(json.dumps({
                "server_container": "demo-server", "run_id": "demo-1", "port": 18625,
                "preseeded_shared_dir": "Common",
            }))

            result = MOD.cmd_seed(runner, state_dir=state, task_dir=task_dir)
            manifest = json.loads((state / "seed-manifest.json").read_text())

        self.assertIsNone(result["shared_dir"])
        self.assertEqual(result["file_count"], 1)
        self.assertEqual(manifest["files"][0]["studio_path"], "/qa_designer/ro/collab_ro.lgp")
        self.assertEqual(manifest["files"][0]["container_path"], f"/workdir/{fixture_path}")
        self.assertFalse(any(call[1] in {"stop", "start", "restart"} for call in runner.calls))
        self.assertEqual(len(runner.copy_archives), 1)
        with tarfile.open(fileobj=io.BytesIO(runner.copy_archives[0][1])) as tar:
            self.assertEqual(tar.getnames(), [directory, fixture_path])
            parent = tar.getmember(directory)
            self.assertTrue(parent.isdir())
            self.assertEqual((parent.mode, parent.uid, parent.gid), (0o555, 0, 0))
            fixture = tar.getmember(fixture_path)
            self.assertEqual((fixture.mode, fixture.uid, fixture.gid), (0o444, 0, 0))
            self.assertEqual(tar.extractfile(fixture).read(), package)

    def test_seed_shared_without_matching_preseed_copies_config_while_server_is_stopped(self) -> None:
        runner = FakeRunner()
        server = "demo-server"
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            task_dir = state / "s13-collaboration-ro"
            (task_dir / "fixtures").mkdir(parents=True)
            (state / "stand.json").write_text(json.dumps({
                "server_container": server, "run_id": "demo-1", "port": 18625,
            }))

            MOD.cmd_seed(runner, state_dir=state, task_dir=task_dir, shared_dir="Common")

        copy = ["docker", "cp", "-", f"{server}:/workdir"]
        self.assertEqual(runner.calls[:4], [
            ["docker", "stop", server],
            copy,
            copy,
            ["docker", "start", server],
        ])

    def test_seed_other_keeps_common_acl_through_following_default_s13_seed(self) -> None:
        class SharedConfigRunner(FakeRunner):
            def __init__(self):
                super().__init__()
                self.shared_config = b""

            def run(self, args, **kwargs):
                result = super().run(args, **kwargs)
                if args[:3] == ["docker", "cp", "-"]:
                    with tarfile.open(fileobj=io.BytesIO(kwargs["input_bytes"])) as tar:
                        if "SharedDirectories.cfg" in tar.getnames():
                            self.shared_config = tar.extractfile("SharedDirectories.cfg").read()
                if args[:2] == ["docker", "exec"] and args[-1] == "/workdir/SharedDirectories.cfg":
                    return self.shared_config.decode()
                return result

        runner = SharedConfigRunner()
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            task_dir = state / "s13-collaboration-ro"
            (task_dir / "fixtures").mkdir(parents=True)
            (state / "stand.json").write_text(json.dumps({
                "server_container": "demo-server", "run_id": "demo-1", "port": 18625,
                "preseeded_shared_dir": "Common",
            }))

            MOD.cmd_seed(runner, state_dir=state, task_dir=task_dir, shared_dir="Other")
            MOD.cmd_seed(runner, state_dir=state, task_dir=task_dir)
            snapshot = state / "inspect.json"
            MOD.cmd_inspect(runner, state_dir=state, output=snapshot)
            config = json.loads(snapshot.read_text())["shared_directories_cfg"]

        acls = {
            entry.attrib["Name"]: {item.attrib["User"] for item in entry.findall("Permissions/Item")}
            for entry in ET.fromstring(config).findall("Item")
        }
        self.assertEqual(acls, {
            "Common": {"qa_designer", "qa_viewer"},
            "Other": {"qa_designer", "qa_viewer"},
        })

    def test_seed_s09_fails_when_predecessor_cannot_be_created(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            task_dir = state / "s09-scheduler"
            (task_dir / "fixtures").mkdir(parents=True)
            (state / "stand.json").write_text(json.dumps({
                "server_container": "demo-server", "run_id": "demo-1", "port": 18610,
                "url": "http://127.0.0.1:18610/app/",
            }))
            credentials = state / "credentials"
            credentials.mkdir()
            (credentials / "qa_designer.json").write_text(json.dumps({
                "username": "qa_designer", "password": "test-only",
            }))

            docker = state / "docker"
            docker.write_text("#!/bin/sh\nexit 0\n")
            docker.chmod(0o700)
            helper = state / "node"
            helper.write_text("#!/bin/sh\necho 'predecessor UI timeout' >&2\nexit 1\n")
            helper.chmod(0o700)
            result = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), "seed", "--state-dir", str(state), "--task-dir", str(task_dir)],
                env={
                    **os.environ,
                    "PATH": f"{state}{os.pathsep}{os.defpath}",
                    "STUDIO_EPHEMERAL_NODE": str(helper),
                    "STUDIO_EPHEMERAL_BROWSER": str(helper),
                },
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(result.returncode, 2, result.stdout)
            self.assertIn("predecessor UI timeout", json.loads(result.stderr)["error"])
            self.assertFalse((state / "seed-manifest.json").exists())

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

    def test_scheduler_snapshot_reads_job_editor_end_time(self) -> None:
        self.assertIn("end_time: readScheduleDate('edtEndTime')", MOD.INSPECT_SCHEDULER_JS)

    def test_inspect_exits_nonzero_when_required_evidence_is_unavailable(self) -> None:
        cases = [
            ("s09-scheduler", "exit 0", "echo 'scheduler UI timeout test-only' >&2; exit 1", True, "scheduler UI timeout"),
            ("s09-scheduler", "exit 0", """echo '{"available": false}'""", True, "scheduler snapshot"),
            ("s09-scheduler", "exit 0", "exit 0", False, "credentials missing"),
            ("s01-access-manage", "echo 'container unavailable' >&2; exit 1", "exit 0", False, "container unavailable"),
        ]
        for task_id, docker_body, node_body, has_credentials, error in cases:
            with self.subTest(error=error), tempfile.TemporaryDirectory() as tmp:
                state = Path(tmp)
                (state / "stand.json").write_text(json.dumps({
                    "server_container": "demo-server", "run_id": "demo-1", "port": 18610,
                    "url": "http://127.0.0.1:18610/app/",
                }))
                (state / "seed-manifest.json").write_text(json.dumps({"task_id": task_id}))
                if has_credentials:
                    (state / "credentials").mkdir()
                    (state / "credentials" / "qa_designer.json").write_text(json.dumps({
                        "username": "qa_designer", "password": "test-only",
                    }))
                for name, body in (("docker", docker_body), ("node", node_body)):
                    executable = state / name
                    executable.write_text(f"#!/bin/sh\n{body}\n")
                    executable.chmod(0o700)

                out = state / "inspect.json"
                result = subprocess.run(
                    [sys.executable, str(SCRIPT_PATH), "inspect", "--state-dir", str(state), "--output", str(out)],
                    env={
                        **os.environ,
                        "PATH": f"{state}{os.pathsep}{os.defpath}",
                        "STUDIO_EPHEMERAL_NODE": str(state / "node"),
                        "STUDIO_EPHEMERAL_BROWSER": str(state / "node"),
                    },
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 2, result.stdout)
                self.assertIn(error, json.loads(result.stderr)["error"])
                self.assertNotIn("test-only", result.stderr)
                self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()

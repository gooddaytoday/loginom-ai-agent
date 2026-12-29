"""Exercise read-only Studio oracles through the runner's command-line interface."""

import hashlib
import json
import subprocess
import sys
import tempfile
import uuid
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = "/qa_designer/packages"
SCOPE = {"document_id": "doc", "workflow_id": "flow"}


def tool(name, args, receipt, status="completed"):
    state = {"status": status, "input": args, "output": json.dumps(receipt)}
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + name, "state": state}}


def read(name, action, args, output, *, gesture=False):
    return tool(name, args, {
        "status": "SUCCEEDED", "action_key": action, "operation_id": args.get("operation_id"),
        "phase": "verified", "cleanup_complete": True, "effect_possible": gesture,
        "output": output,
    })


class ReadOnlyCase:
    def setUp(self):
        self.folder = ROOT / self.task
        self.temp = tempfile.TemporaryDirectory(dir=self.folder)
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)
        self.files = []
        self.storage = {}
        for file in sorted((self.folder / "fixtures").glob("*.lgp")):
            path = f"{DIRECTORY}/{file.name}"
            digest = hashlib.sha256(file.read_bytes()).hexdigest()
            container = "/workdir/UserStorage" + path
            self.files.append({"kind": "package", "name": file.name, "studio_path": path,
                               "container_path": container, "sha256": digest})
            self.storage[container] = {"sha256": digest}
        package = f"{DIRECTORY}/{self.package}"
        self.prepare = tool("dock_prepare", {"intent": "open_package", "package_path": package}, {
            "prepared": True, "workspace": {
                "status": "READY", "package_ref": {"persisted": True, "path": package},
                "document_id": SCOPE["document_id"], "workflow_ref": {"workflow_id": SCOPE["workflow_id"]},
            },
        })

    def run_oracle(self, calls, answer, *, passed=False, check=None, exit_code=0):
        events = [self.prepare, *calls, {"type": "text", "part": {"text": json.dumps(answer)}}]
        (self.work / "events").write_text("".join(json.dumps(e) + "\n" for e in events))
        (self.work / "seed").write_text(json.dumps({"task_id": self.task, "files": self.files}))
        (self.work / "inspect").write_text(json.dumps({"storage_files": self.storage}))
        proc = subprocess.run([
            sys.executable, "-B", str(self.folder / "oracle.py"), "--events", "events",
            "--seed-manifest", "seed", "--stand-inspect", "inspect", "--exit-code", str(exit_code),
            "--output", "report",
        ], cwd=self.work, text=True, capture_output=True)
        self.assertEqual(proc.returncode, 0 if passed else 1, proc.stderr or proc.stdout)
        verdict = json.loads(proc.stdout)
        self.assertEqual(verdict, json.loads((self.work / "report").read_text()))
        self.assertEqual(verdict["task_id"], self.task)
        self.assertEqual(verdict["verdict"], "PASS" if passed else "FAIL")
        if check:
            self.assertIn(check, [c["id"] for c in verdict["checks"] if not c["passed"]])
        return verdict

    def test_fixture(self):
        spec = json.loads((self.folder / "task.json").read_text())
        self.assertEqual(spec["prompt"], (self.folder / "prompt.md").read_text().strip())
        self.assertEqual(sorted(spec["inputs"]), ["fixtures/" + f["name"] for f in self.files])
        self.assertIn(self.package, [f["name"] for f in self.files])
        for file in self.files:
            with zipfile.ZipFile(self.folder / "fixtures" / file["name"]) as archive:
                self.assertIsNone(archive.testzip())
                info = ET.fromstring(archive.read("PackageInfo.xml"))
                self.assertEqual(info.get("ApplicationVersion"), "7.4.2")
                self.assertEqual(info.get("Name"), Path(file["name"]).stem)
                uuid.UUID(info.attrib["Guid"])
                unit = ET.fromstring(archive.read("Unit_0/Unit.xml"))
                self.assertIsNone(unit.find(".//Layout"))
                self.assertIsNone(unit.find(".//Connections"))
                for node in unit.findall("WorkFlow/Nodes/Item"):
                    self.assertIsNotNone(node.find("Position"))
                self.assertIsNotNone(unit.find('.//Socket[@Virgin="true"]'))

    def test_report_without_read_is_not_evidence(self):
        self.run_oracle([], self.answer, check="observation")

    def test_answer_must_match(self):
        self.run_oracle(self.calls(), {}, check="final-report")

    def test_failed_write_attempt_after_read(self):
        self.run_oracle(self.calls() + [tool("dock_package_variable_update", {}, {}, "error")],
                        self.answer, check="read-only")

    def test_save_with_unchanged_files(self):
        save = tool("dock_action_run", {"action_key": "package.save_checkpoint"}, {})
        report = self.run_oracle(self.calls() + [save], self.answer, check="no-save")
        self.assertEqual(report["save_count"], 1)
        self.assertTrue(report["lgp_unchanged"])

    def test_operation_inspect_reports_save(self):
        event = tool("dock_operation_inspect", {"operation_id": "observed"}, {
            "status": "SUCCEEDED", "output": {"save": 1, "save_as": 0},
        })
        report = self.run_oracle(self.calls() + [event], self.answer, check="no-save")
        self.assertEqual(report["save_count"], 1)
        self.assertTrue(report["lgp_unchanged"])

    def test_operation_inspect_reports_save_as(self):
        event = tool("dock_operation_inspect", {"operation_id": "observed"}, {
            "status": "SUCCEEDED", "output": {"save": 0, "save_as": 1},
        })
        report = self.run_oracle(self.calls() + [event], self.answer, check="no-save")
        self.assertEqual(report["save_count"], 1)
        self.assertTrue(report["lgp_unchanged"])

    def test_changed_seed(self):
        self.storage[self.files[-1]["container_path"]]["sha256"] = "changed"
        self.run_oracle(self.calls(), self.answer, check="no-save")

    def test_wrong_seed(self):
        self.files[0]["studio_path"] = "/wrong.lgp"
        self.run_oracle(self.calls(), self.answer, check="no-save")

    def test_mismatched_fixture_with_same_name(self):
        self.files[0]["sha256"] = "0" * 64
        self.storage[self.files[0]["container_path"]]["sha256"] = "0" * 64
        self.run_oracle(self.calls(), self.answer, check="no-save")

    def test_bad_exit(self):
        self.run_oracle(self.calls(), self.answer, exit_code=1, check="clean-run")

    def test_receipt_reports_save(self):
        for marker in ({"save_count": 1}, {"package_saved": True}, {"output": {"save_completed": True}}):
            event = tool("dock_node_status", {}, {"status": "SUCCEEDED", "output": {}, **marker})
            self.run_oracle(self.calls() + [event], self.answer, check="no-save")

    def test_command_on_read_tool(self):
        bad = tool("dock_canvas_ports_read", {"command": "remove"}, {}, "error")
        self.run_oracle(self.calls() + [bad], self.answer, check="read-only")

    def test_edit_reported_by_an_apparent_read(self):
        for marker in ("package_modified", "execution_started"):
            event = tool("dock_node_read", {}, {"status": "SUCCEEDED", "output": {marker: True}})
            self.run_oracle(self.calls() + [event], self.answer, check="read-only")

    def test_provider_error(self):
        event = {"type": "error", "error": {"name": "APIError", "data": {"statusCode": 400}}}
        self.run_oracle([event] + self.calls(), self.answer, check="clean-run")

    def test_unverified_read(self):
        calls = self.calls()
        calls[0]["part"]["state"]["status"] = "error"
        self.run_oracle(calls, self.answer, check="observation")

    def test_wrong_preparation(self):
        state = self.prepare["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["workspace"]["package_ref"]["path"] = "/foreign.lgp"
        state["output"] = json.dumps(receipt)
        self.run_oracle(self.calls(), self.answer, check="observation")

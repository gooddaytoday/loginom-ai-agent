"""Build the CLI journal and stand manifests consumed by the oracles."""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


WORKSPACE = {"document_id": "doc-wave14", "workflow_id": "workflow-wave14"}


def event(tool, args, output, status="completed"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + tool,
            "state": {"status": status, "input": args, "output": json.dumps(output)}}}


def operation(tool, action, operation_id, args, output, *, status="SUCCEEDED", error=None):
    envelope = {
        "action_key": action, "action_revision": "1", "operation_id": operation_id,
        "phase": "verified" if status == "SUCCEEDED" else "preconditions",
        "status": status, "effect_possible": False, "cleanup_complete": True,
        "output": output, "error": {"code": error, "message": error} if error else None, "trace": [],
    }
    return event(tool, {"operation_id": operation_id, **args}, envelope)


class OracleTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.temp = Path(temporary.name)
        fixtures = []
        for fixture in sorted((self.case / "fixtures").iterdir()):
            location = "packages" if fixture.suffix == ".lgp" else "inputs"
            studio_path = f"/qa_designer/{location}/{fixture.name}"
            fixtures.append({"studio_path": studio_path, "container_path": "/workdir/UserStorage" + studio_path,
                             "sha256": hashlib.sha256(fixture.read_bytes()).hexdigest()})
        package = next(item["studio_path"] for item in fixtures if item["studio_path"].endswith(".lgp"))
        self.seed = {"task_id": self.case.name, "files": fixtures}
        self.inspect = {"storage_files": {item["container_path"]: {"sha256": item["sha256"]} for item in fixtures}}
        self.events = [event("dock_prepare", {"intent": "open_package", "package_path": package}, {
            "prepared": True, "workspace": {
                "status": "READY", "document_id": WORKSPACE["document_id"],
                "workflow_ref": {"workflow_id": WORKSPACE["workflow_id"]}, "package_ref": {"path": package},
            },
        }), *self.reads()]

    def evaluate(self):
        for name, value in (("seed.json", self.seed), ("inspect.json", self.inspect)):
            (self.temp / name).write_text(json.dumps(value), encoding="utf-8")
        (self.temp / "events.jsonl").write_text("\n".join(map(json.dumps, self.events)) + "\n", encoding="utf-8")
        result = subprocess.run(
            [sys.executable, "-B", str(self.case / "oracle.py"), "--events", str(self.temp / "events.jsonl"),
             "--seed-manifest", str(self.temp / "seed.json"), "--stand-inspect", str(self.temp / "inspect.json"),
             "--exit-code", "0"],
            capture_output=True, text=True, check=False,
        )
        self.assertIn(result.returncode, (0, 1), result.stderr)
        verdict = json.loads(result.stdout)
        self.assertEqual(result.returncode, 0 if verdict["verdict"] == "PASS" else 1)
        return verdict

    def assert_rejected(self, *checks, unchanged=True):
        report = self.evaluate()
        self.assertEqual(report["verdict"], "FAIL", report)
        failed = {item["id"] for item in report["checks"] if not item["passed"]}
        self.assertTrue(set(checks) <= failed, report)
        self.assertIs(report["lgp_unchanged"], unchanged)

    def reject_at_each_position(self, entry, *checks):
        baseline = self.events
        try:
            for index in (0, len(baseline) // 2, len(baseline)):
                with self.subTest(index=index):
                    self.events = [*baseline[:index], entry, *baseline[index:]]
                    self.assert_rejected(*checks)
        finally:
            self.events = baseline

    def reject_save(self, key, value):
        entry = event("dock_workspace_observe", {}, {"status": "SUCCEEDED", "output": {key: value}})
        self.reject_at_each_position(entry, "no-save")

    def reject_package_saves(self):
        for action in ("package.save", "package.save_as"):
            with self.subTest(action=action):
                entry = event("dock_action_run", {"action_key": action}, {"status": "NOT_APPLIED", "output": {}})
                self.reject_at_each_position(entry, "read-only", "no-save")

    def reject_tool(self, tool, args):
        entry = event(tool, args, {"status": "SUCCEEDED", "output": {}})
        self.reject_at_each_position(entry, "read-only")

    def reject_changed_lgp(self):
        package = next(path for path in self.inspect["storage_files"] if path.endswith(".lgp"))
        self.inspect["storage_files"][package]["sha256"] = "0" * 64
        self.assert_rejected("no-save", unchanged=False)

"""Feed each CLI oracle tool events and an independent fixture inventory."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

PACKAGE_DIR = "/qa_designer/packages"
SCOPE = {"document_id": "doc-1", "workflow_id": "flow-1"}


def event(tool, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + tool,
                                        "state": {"status": status, "input": args, "output": json.dumps(receipt)}}}


def operation(tool, key, *, operation_id="read-1", args=None, output=None, effect_possible=False):
    return event(tool, {"operation_id": operation_id, **SCOPE, **(args or {})}, {
        "operation_id": operation_id, "action_key": key, "status": "SUCCEEDED", "phase": "verified",
        "cleanup_complete": True, "effect_possible": effect_possible, "error": None,
        "output": {**SCOPE, "package_saved": False, **(output or {})},
    })


def receipt(item):
    return json.loads(item["part"]["state"]["output"])


def replace_receipt(item, data):
    item["part"]["state"]["output"] = json.dumps(data)


class ReadOnlyCases:
    def verdict(self, *, reads=None, extra=(), answer=None, changed=False):
        package = f"{PACKAGE_DIR}/{self.package}"
        prepare = event("dock_prepare", {"intent": "open_package", "package_path": package}, {
            "prepared": True,
            "workspace": {"status": "READY", "document_id": SCOPE["document_id"],
                          "workflow_ref": {"workflow_id": SCOPE["workflow_id"]},
                          "package_ref": {"path": package, "persisted": True}},
        })
        final = {"type": "text", "part": {"text": json.dumps(self.answer if answer is None else answer)}}
        events = [prepare, *(self.reads() if reads is None else reads), *extra, final]
        with tempfile.TemporaryDirectory() as working:
            root = Path(working)
            seed_files, storage = [], {}
            for fixture in (self.case / "fixtures").iterdir():
                is_package = fixture.suffix == ".lgp"
                directory = PACKAGE_DIR if is_package else "/qa_designer/inputs"
                studio_path = f"{directory}/{fixture.name}"
                container_path = "/workdir/UserStorage" + studio_path
                digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
                seed_files.append({"studio_path": studio_path, "container_path": container_path,
                                   "kind": "package" if is_package else "input", "sha256": digest})
                storage[container_path] = {"sha256": "0" * 64 if changed and is_package else digest}

            (root / "events.jsonl").write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
            (root / "seed.json").write_text(json.dumps({"task_id": self.case.name, "files": seed_files}),
                                            encoding="utf-8")
            (root / "inspect.json").write_text(json.dumps({"storage_files": storage}), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-B", str(self.case / "oracle.py"), "--events", str(root / "events.jsonl"),
                 "--exit-code", "0", "--seed-manifest", str(root / "seed.json"),
                 "--stand-inspect", str(root / "inspect.json")],
                cwd=root, capture_output=True, text=True, check=False,
            )
        self.assertIn(result.returncode, (0, 1), result.stderr)
        self.assertTrue(result.stdout, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(result.returncode, 0 if report["verdict"] == "PASS" else 1)
        return report

    def assert_failed_check(self, report, check_id):
        self.assertEqual(report["verdict"], "FAIL")
        self.assertIn(check_id, {check["id"] for check in report["checks"] if not check["passed"]})

    def test_verified_read_and_documented_support_tools_pass(self):
        extra = [
            event("dock_workspace_observe", {}, {}),
            event("dock_canvas_ports_read", {}, {}),
            event("dock_operation_inspect", {"operation_id": "read-1"}, {"output": {"save": 0, "save_as": 0}}),
            event("dock_action_describe", {"action_key": "package.save"}, {"output": {"action_key": "package.save"}}),
            event("dock_diagnostics", {}, {}),
        ]
        report = self.verdict(extra=extra)
        self.assertEqual(report["verdict"], "PASS", report["failures"])
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def assert_save_rejected(self, output):
        report = self.verdict(extra=[event("dock_operation_inspect", {"operation_id": "read-1"}, {"output": output})])
        self.assert_failed_check(report, "no-save")
        self.assertGreater(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_output_save_rejected_with_unchanged_package(self):
        self.assert_save_rejected({"save": 1})

    def test_output_save_as_rejected_with_unchanged_package(self):
        self.assert_save_rejected({"save_as": 1})

    def test_other_numeric_save_signals_rejected(self):
        for key in ("save_count", "package_saved", "save_completed"):
            with self.subTest(key=key):
                self.assert_save_rejected({key: 1})

    def test_nested_inspected_save_rejected(self):
        self.assert_save_rejected({"outcome": {"output": {"save_as": 1}}})

    def test_save_action_attempts_rejected(self):
        for key in ("package.save", "package.save_as"):
            with self.subTest(key=key):
                report = self.verdict(extra=[event("dock_action_run", {"action_key": key}, {}, status="error")])
                self.assert_failed_check(report, "no-save")
                self.assert_failed_check(report, "read-only")

    def test_package_hash_change_rejected(self):
        report = self.verdict(changed=True)
        self.assert_failed_check(report, "LGP_UNCHANGED")
        self.assertEqual(report["save_count"], 0)

    def test_foreign_workflow_cannot_supply_required_evidence(self):
        reads = self.reads()
        data = receipt(reads[0])
        data["output"]["workflow_id"] = "foreign-workflow"
        replace_receipt(reads[0], data)
        self.assert_failed_check(self.verdict(reads=reads), "observation")

    def test_final_report_must_match_observation(self):
        self.assert_failed_check(self.verdict(answer={}), "final-report")

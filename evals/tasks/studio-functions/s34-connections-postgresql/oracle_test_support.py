"""Build the CLI transcript and stand inputs used by the Wave 11 oracle tests."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from wave11_oracle import INPUTS, PACKAGES, oc

SCOPE = {"document_id": "doc-1", "workflow_id": "wf-1"}


def tool(name, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + name, "state": {
        "input": args, "status": status, "output": json.dumps(receipt or {}, ensure_ascii=False),
    }}}


def receipt_tool(name, key, args, output, phase="verified", **markers):
    return tool(name, args, {
        "action_key": key, "status": "SUCCEEDED", "operation_id": args["operation_id"],
        "phase": phase, "cleanup_complete": True, "effect_possible": False, "error": None,
        "output": output, **markers,
    })


class OracleTest(unittest.TestCase):
    def assert_verdict(self, *, verdict="PASS", failed=(), extra=(), extra_position="end", answer=None, changed_file=False,
                       missing_file=False, wrong_seed=False, prepare=True, evidence=None, save_count=None):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            manifest = []
            post_run = {}
            for fixture in (self.case / "fixtures").iterdir():
                is_package = fixture.suffix == ".lgp"
                path = f"{PACKAGES if is_package else INPUTS}/{fixture.name}"
                digest = oc.sha256_file(fixture)
                container = "/workdir/UserStorage" + path
                manifest.append({"studio_path": path, "container_path": container, "sha256": digest,
                                 "kind": "package" if is_package else "input"})
                post_run[container] = {"sha256": digest}
                if fixture.name == self.package and changed_file:
                    post_run[container]["sha256"] = "0" * 64
                if fixture.name == self.package and missing_file:
                    del post_run[container]
            seed = {"task_id": "another-task" if wrong_seed else self.case.name, "files": manifest}
            path = f"{PACKAGES}/{self.package}"
            calls = [tool("dock_prepare", {"intent": "open_package", "package_path": path}, {
                "prepared": True, "workspace": {
                    "status": "READY", "document_id": SCOPE["document_id"],
                    "workflow_ref": {"workflow_id": SCOPE["workflow_id"]},
                    "package_ref": {"path": path, "persisted": True},
                },
            })] if prepare else []
            calls.extend(self.evidence() if evidence is None else evidence)
            index = {"start": 0, "middle": len(calls) // 2, "end": len(calls)}[extra_position]
            calls[index:index] = extra
            calls.append({"type": "text", "part": {"text": json.dumps(
                self.answer if answer is None else answer, ensure_ascii=False)}})
            (root / "events").write_text("\n".join(json.dumps(call, ensure_ascii=False) for call in calls), encoding="utf-8")
            (root / "seed").write_text(json.dumps(seed), encoding="utf-8")
            (root / "stand").write_text(json.dumps({"storage_files": post_run}), encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, "-B", str(self.case / "oracle.py"), "--events", str(root / "events"),
                 "--exit-code", "0", "--seed-manifest", str(root / "seed"), "--stand-inspect", str(root / "stand")],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, int(verdict != "PASS"), proc.stderr or proc.stdout)
            report = json.loads(proc.stdout)
            self.assertEqual(report["verdict"], verdict)
            self.assertEqual({check["id"] for check in report["checks"] if not check["passed"]}, set(failed))
            if save_count is not None:
                self.assertEqual(report["save_count"], save_count)
            if not (changed_file or missing_file or wrong_seed):
                self.assertIs(report["lgp_unchanged"], True)

    def test_base_read_tools_are_allowed(self):
        names = ("dock_workspace_observe", "dock_canvas_ports_read", "dock_operation_inspect",
                 "dock_action_describe", "dock_diagnostics")
        self.assert_verdict(extra=[tool(name, {}, {}) for name in names], save_count=0)

    def test_refused_save_attempts_also_fail(self):
        for action_key in ("package.save_checkpoint", "package.save_as"):
            with self.subTest(action_key=action_key):
                self.assert_verdict(verdict="FAIL", failed=("read-only", "no-save"), save_count=1,
                                    extra=[tool("dock_action_run", {"action_key": action_key}, {}, "error")])

    def test_nonzero_save_counter_fails(self):
        self.assert_verdict(verdict="FAIL", failed=("no-save",), save_count=1,
                            extra=[tool("dock_diagnostics", {}, {"save_as_count": 1})])

    def test_receipt_output_save_fails_with_unchanged_files(self):
        self.assert_output_save_fails("save")

    def test_receipt_output_save_as_fails_with_unchanged_files(self):
        self.assert_output_save_fails("save_as")

    def assert_output_save_fails(self, counter):
        for value in (1, 0.5):
            with self.subTest(counter=counter, value=value):
                self.assert_verdict(verdict="FAIL", failed=("no-save",), save_count=1, extra=[
                    receipt_tool("dock_operation_inspect", "storage.list", {"operation_id": "readback"}, {counter: value}),
                ])

    def assert_inspected_saves_fail(self):
        outcomes = [
            {"action_key": action, "output": {}} for action in ("package.save", "package.save_as")
        ] + [
            {"action_key": "storage.list", "output": {counter: value}}
            for counter in ("save", "save_as") for value in (1, 0.5)
        ]
        for position in ("start", "middle", "end"):
            for outcome in outcomes:
                with self.subTest(position=position, outcome=outcome):
                    self.assert_verdict(verdict="FAIL", failed=("no-save",), save_count=1, extra_position=position,
                                        extra=[receipt_tool("dock_operation_inspect", "operation.inspect",
                                                            {"operation_id": "readback"}, {"outcome": outcome})])

    def test_inspected_read_outcomes_do_not_count_as_saves(self):
        self.assert_verdict(save_count=0, extra=[
            receipt_tool("dock_operation_inspect", "operation.inspect", {"operation_id": f"readback-{index}"},
                         {"outcome": {"action_key": "storage.list", "output": {"save": value, "save_as": value}}})
            for index, value in enumerate((0, -0.5, True, "1"))
        ])

    def test_changed_package_fails(self):
        self.assert_verdict(verdict="FAIL", failed=("no-save",), changed_file=True)

    def test_missing_package_fails(self):
        self.assert_verdict(verdict="FAIL", failed=("no-save",), missing_file=True)

    def test_wrong_seed_manifest_fails(self):
        self.assert_verdict(verdict="FAIL", failed=("no-save",), wrong_seed=True)

    def test_final_only_is_insufficient(self):
        self.assert_verdict(verdict="FAIL", failed=("observation", "final-report"), evidence=[])

    def test_unprepared_receipt_fails(self):
        self.assert_verdict(verdict="FAIL", failed=("observation", "final-report"), prepare=False)

    def test_mismatched_final_report_fails(self):
        self.assert_verdict(verdict="FAIL", failed=("final-report",), answer={"claimed": True})

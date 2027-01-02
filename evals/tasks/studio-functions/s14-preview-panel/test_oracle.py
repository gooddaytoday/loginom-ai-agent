import json
import sys
from pathlib import Path
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


class PreviewPanelOracleTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.package = "/qa_designer/packages/preview_demo.lgp"
        self.path = f"/workdir/UserStorage{self.package}"

    def evaluate(self, *, rows=3, port="{58F7E6C3-511E-39D7-8853-036E0A1A7612}",
                 command="inspect", status="SUCCEEDED", report_rows=3, save=False, changed=False, extra=()):
        panel = {
            "document_id": "doc-1", "workflow_id": "workflow-1", "action": command,
            "visible": True, "state": "ready", "placement": "docked_bottom",
            "active_node_id": "{8FD9786C-4138-4897-9CFC-AA317AC78133}",
            "active_port_guid": port, "active_port_kind": "table",
            "execution_started": False, "package_saved": False,
            "summary": {"row_count": rows, "column_count": 2},
        }

        def tool(name, args, output):
            return {"type": "tool_use", "part": {"type": "tool", "tool": f"loginom_{name}",
                    "state": {"status": "completed", "input": args, "output": json.dumps(output)}}}

        events = [
            tool("dock_prepare", {"intent": "open_package", "package_path": self.package},
                 {"prepared": True, "workspace": {"status": "READY", "document_id": "doc-1",
                  "workflow_ref": {"workflow_id": "workflow-1"}, "package_ref": {"path": self.package}}}),
            tool("dock_preview_panel", {"action": command}, {"status": status, "output": panel}),
            *(tool(name, args, receipt) for name, args, receipt in extra),
            {"type": "text", "part": {"text": json.dumps({
                "rows": report_rows, "columns": 2, "placement": "docked_bottom",
            })}},
        ]
        if save:
            events.insert(-1, tool("dock_action_run", {"action_key": "package.save"}, {"status": "REFUSED"}))
        event_path = self.root / "events.jsonl"
        event_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        manifest = self.root / "seed.json"
        manifest.write_text(json.dumps({"files": [{
            "studio_path": self.package, "container_path": self.path, "sha256": "a" * 64,
        }]}), encoding="utf-8")
        inspect = self.root / "inspect.json"
        inspect.write_text(json.dumps({"storage_files": {self.path: {
            "sha256": ("b" if changed else "a") * 64,
        }}}), encoding="utf-8")
        return oracle.evaluate(events_path=event_path, stderr_path=None, archive_dir=None,
                               stand_inspect_path=inspect, seed_manifest_path=manifest, exit_code=0)

    def test_confirmed_target_panel_passes(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_allows_canvas_reads_and_rejects_unrelated_writes(self):
        canvas = ("dock_canvas_ports_read", {}, {})
        report = self.evaluate(extra=[canvas])
        self.assertEqual(report["verdict"], "PASS", report)
        for name in ("dock_ui_action", "dock_scenario_link", "dock_package_save_checkpoint"):
            with self.subTest(name=name):
                report = self.evaluate(extra=[canvas, (name, {}, {"status": "REFUSED"})])
                self.assertIn("read-only", [check["id"] for check in report["checks"] if not check["passed"]])

    def test_requires_ready_snapshot_for_exact_output(self):
        for changes in ({"rows": 0}, {"port": "different-port"}, {"status": "REFUSED"}, {"command": "open"}):
            with self.subTest(changes=changes):
                self.assertEqual(self.evaluate(**changes)["verdict"], "FAIL")

    def test_wrong_report_fails_even_with_correct_receipt(self):
        self.assertEqual(self.evaluate(report_rows=20)["verdict"], "FAIL")

    def test_save_attempt_or_changed_package_fails(self):
        for changes in ({"save": True}, {"changed": True}):
            with self.subTest(changes=changes):
                report = self.evaluate(**changes)
                self.assertEqual(report["verdict"], "FAIL")
                self.assertEqual(report["save_count"], int(changes.get("save", False)))
                self.assertEqual(report["lgp_unchanged"], not changes.get("changed", False))

    def test_allows_ui_inspection_and_ports_inspect(self):
        extra = [
            ("dock_canvas_nodes_view", {"action": "select_nodes"}, {"status": "SUCCEEDED", "output": {}}),
            ("dock_canvas_nodes_view", {"action": "show_inspector"}, {"status": "SUCCEEDED", "output": {}}),
            ("dock_canvas_nodes_inspector", {"action": "read"}, {"status": "SUCCEEDED", "output": {}}),
            ("dock_ports_inspect", {"operation_id": "p", "node_id": "n"},
             {"status": "SUCCEEDED", "output": {"package_saved": False}}),
        ]
        report = self.evaluate(extra=extra)
        self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_mutating_ui_actions_and_node_apply(self):
        for call in (
            ("dock_canvas_nodes_view", {"action": "delete"}, {"status": "REFUSED"}),
            ("dock_canvas_nodes_inspector", {"action": "edit"}, {"status": "REFUSED"}),
            ("dock_node_apply", {"mode": "delimited"}, {"status": "REFUSED"}),
        ):
            with self.subTest(call=call[:2]):
                report = self.evaluate(extra=[call])
                self.assertIn("read-only", [check["id"] for check in report["checks"] if not check["passed"]])

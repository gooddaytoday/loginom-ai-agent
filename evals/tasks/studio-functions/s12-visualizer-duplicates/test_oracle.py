import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


class DuplicatesOracleTest(unittest.TestCase):
    def evaluate(self, *, bad_flags=False, truncated=False, swapped_roles=False, wrong_workflow=False,
                 wrong_report=False, save=False, changed=False, extra=()):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        root = Path(root.name)
        package = "/qa_designer/packages/duplicates_demo.lgp"
        path = f"/workdir/UserStorage{package}"

        def tool(name, args, output):
            return {"type": "tool_use", "part": {"type": "tool", "tool": f"loginom_{name}",
                    "state": {"status": "completed", "input": args, "output": json.dumps(output)}}}

        values = [(1, "A", "Red", True, True), (2, "A", "Red", True, True),
                  (3, "A", "Blue", False, True), (4, "B", "Green", False, False)]
        if bad_flags:
            # Keep both totals unchanged while moving a duplicate flag onto the wrong row.
            values[1] = (2, "A", "Red", False, True)
            values[2] = (3, "A", "Blue", True, True)
        rows = [{"row": index, "values": {"RecordId": index, "ItemKey": key, "Outcome": value},
                 "duplicate": duplicate, "contradiction": contradiction}
                for index, key, value, duplicate, contradiction in values]
        readback = {"status": "SUCCEEDED", "output": {
            "document_id": "doc-1", "workflow_id": "other" if wrong_workflow else "workflow-1",
            "node_id": "duplicates-node", "action": "read", "save": 0, "save_as": 0,
            "data": {"ready": True, "created": True,
                     "columns": [{"name": "ItemKey", "role": "output" if swapped_roles else "input"},
                                 {"name": "Outcome", "role": "input" if swapped_roles else "output"}],
                     "table": {"row_count": 4, "row_offset": 0, "rows_truncated": truncated,
                               "rows": rows[:3] if truncated else rows}},
        }}
        events = [
            tool("dock_prepare", {"intent": "open_package", "package_path": package},
                 {"prepared": True, "workspace": {"status": "READY", "document_id": "doc-1",
                  "workflow_ref": {"workflow_id": "workflow-1"}, "package_ref": {"path": package}}}),
            tool("dock_visualizer_duplicates", {"action": "read"}, readback),
            *(tool(name, args, receipt) for name, args, receipt in extra),
            {"type": "text", "part": {"text": json.dumps({
                "duplicate_ids": [1, 3] if wrong_report else [2, 1],
                "contradiction_ids": [1, 2, 3],
            })}},
        ]
        if save:
            events.insert(-1, tool("dock_action_run", {"action_key": "package.save_as"}, {"status": "REFUSED"}))
        event_path = root / "events.jsonl"
        event_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        manifest = root / "seed.json"
        manifest.write_text(json.dumps({"files": [{
            "studio_path": package, "container_path": path, "sha256": "a" * 64,
        }]}), encoding="utf-8")
        inspect = root / "inspect.json"
        inspect.write_text(json.dumps({"storage_files": {path: {
            "sha256": ("b" if changed else "a") * 64,
        }}}), encoding="utf-8")
        return oracle.evaluate(events_path=event_path, stderr_path=None, archive_dir=None,
                               stand_inspect_path=inspect, seed_manifest_path=manifest, exit_code=0)

    def test_reads_all_flags_and_reports_the_ids(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_allows_canvas_reads_and_rejects_unrelated_writes(self):
        canvas = ("dock_canvas_ports_read", {}, {})
        report = self.evaluate(extra=[canvas])
        self.assertEqual(report["verdict"], "PASS", report)
        for name in ("dock_ui_action", "dock_scenario_link", "dock_package_save_checkpoint"):
            with self.subTest(name=name):
                report = self.evaluate(extra=[canvas, (name, {}, {"status": "REFUSED"})])
                self.assertIn("read-only", [check["id"] for check in report["checks"] if not check["passed"]])

    def test_rejects_correct_totals_with_wrong_row_flags(self):
        self.assertEqual(self.evaluate(bad_flags=True)["verdict"], "FAIL")

    def test_requires_full_view_with_correct_roles_and_binding(self):
        for changes in ({"truncated": True}, {"swapped_roles": True}, {"wrong_workflow": True}):
            with self.subTest(changes=changes):
                self.assertEqual(self.evaluate(**changes)["verdict"], "FAIL")

    def test_rejects_wrong_report_save_attempt_and_changed_package(self):
        for changes in ({"wrong_report": True}, {"save": True}, {"changed": True}):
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
            ("dock_canvas_nodes_inspector", {"action": "expand_all"}, {"status": "SUCCEEDED", "output": {}}),
            ("dock_ports_inspect", {"operation_id": "p", "node_id": "n"},
             {"status": "SUCCEEDED", "output": {"package_saved": False}}),
        ]
        report = self.evaluate(extra=extra)
        self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_importer_mutation_and_unknown_ui_actions(self):
        for call in (
            ("dock_node_apply", {"target": {"type": "imports.text"}, "mode": "delimited"}, {"status": "REFUSED"}),
            ("dock_canvas_nodes_view", {"action": "delete"}, {"status": "REFUSED"}),
            ("dock_canvas_nodes_inspector", {"action": "write"}, {"status": "REFUSED"}),
        ):
            with self.subTest(call=call[:2]):
                report = self.evaluate(extra=[call])
                self.assertIn("read-only", [check["id"] for check in report["checks"] if not check["passed"]])

    def test_prompt_forbids_source_mutation_and_stays_synced(self):
        case_dir = Path(__file__).resolve().parent
        spec = json.loads((case_dir / "task.json").read_text(encoding="utf-8"))
        prompt_md = (case_dir / "prompt.md").read_text(encoding="utf-8").strip()
        self.assertEqual(spec["prompt"], prompt_md)
        self.assertIn("Выполнить узел", prompt_md)
        self.assertIn("Не меняй настройки", prompt_md)
        self.assertNotRegex(prompt_md, r"\b(?:dock|loginom)_[a-z0-9_]+\b")

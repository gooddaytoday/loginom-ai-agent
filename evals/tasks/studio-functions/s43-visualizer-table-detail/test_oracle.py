import json
from pathlib import Path

from wave14_test_support import OracleTest, WORKSPACE, event, operation


class TableDetailOracleTest(OracleTest):
    case = Path(__file__).resolve().parent

    def reads(self):
        target = {
            **WORKSPACE, "node_id": "8fd9786c-4138-4897-9cfc-aa317ac78133",
            "output_port": "Output_Data-0", "view_guid": "03bc0ddb-75ca-4780-8d0b-d49cc1ced556",
        }
        return [
            operation("dock_visualizer_table_detail", "visualizer.table.detail", "details",
                      {**target, "action": "read"}, {
                **target, "port_guid": "58f7e6c3-511e-39d7-8853-036e0a1a7612",
                "open": False, "show_labels": True, "show_names": False, "row_count": 4,
                "selected_row": None, "rows": [], "rows_total": 0, "rows_truncated": False,
                "returned_to_scenario": True, "package_saved": False,
            }),
            operation("dock_visualizer_table_manage", "visualizer.table.manage", "report",
                      {**target, "action": "report_show"}, {},
                      status="NOT_APPLIED", error="TABLE_REPORT_NOT_FOUND"),
            event("dock_canvas_ports_read", {}, {"status": "SUCCEEDED", "output": {}}),
        ]

    def test_reads_panel_state_and_unplaced_report(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_requires_report_lookup(self):
        self.events.pop(-2)
        self.assert_rejected("table-reports")

    def test_requires_the_seeded_row_count(self):
        state = self.events[1]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["row_count"] = 3
        state["output"] = json.dumps(receipt)
        self.assert_rejected("table-detail")

    def test_rejects_output_save(self):
        self.reject_save("save", 1)

    def test_rejects_output_save_as(self):
        self.reject_save("save_as", 1)

    def test_rejects_other_save_markers(self):
        baseline = self.events.copy()
        for key, value in (("save_count", 1), ("save_as_count", 1), ("package_saved", True), ("save_completed", True)):
            with self.subTest(key=key):
                self.events = baseline.copy()
                self.reject_save(key, value)

    def test_rejects_drag(self):
        self.reject_tool("dock_ui_action", {"action": {"verb": "drag"}})

    def test_rejects_scenario_link(self):
        self.reject_tool("dock_scenario_link", {})

    def test_rejects_action_run_link(self):
        self.reject_tool("dock_action_run", {"action_key": "scenario.link"})

    def test_rejects_table_report_mutation(self):
        self.reject_tool("dock_visualizer_table_manage", {"action": "report_add"})

    def test_rejects_table_read_that_creates_a_card(self):
        self.reject_tool("dock_visualizer_table", {"action": "read", "create_if_missing": True})

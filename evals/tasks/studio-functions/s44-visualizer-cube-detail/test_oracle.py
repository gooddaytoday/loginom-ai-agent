import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s43-visualizer-table-detail"))
from wave14_test_support import OracleTest, WORKSPACE, event, operation


class CubeDetailOracleTest(OracleTest):
    case = Path(__file__).resolve().parent

    def reads(self):
        cube = {**WORKSPACE, "node_id": "a1071710-b17f-4709-97a9-307d6af2d40a",
                "output_port": "Output_Data-0", "view_guid": "cube-wave14"}
        received = {**cube, "port_guid": "58f7e6c3-511e-39d7-8853-036e0a1a7612", "package_saved": False,
                    "returned_to_scenario": True}
        selection = {**cube, "action": "read", "cell_path": {"row_path": ["North"], "col_path": [], "fact": "Value"}}
        cell = {"row_index": 0, "col_index": 0}
        return [
            operation("dock_visualizer_cube_detail_records", "visualizer.cube.detail_records", "records",
                      {**selection, "mode": "table"}, {
                **received, "action": "read", "cell": cell, "mode": "table", "enabled": True,
                "rows_total": 2, "rows_truncated": False,
                "columns": [{"name": "Region", "label": "Region", "visible": True, "width": None, "display_format": None},
                            {"name": "Value", "label": "Value", "visible": True, "width": None, "display_format": None}],
                "rows": [["North", "20"], ["North", "22"]],
            }),
            operation("dock_visualizer_cube_detail_stats", "visualizer.cube.detail_stats", "stats", selection, {
                **received, "cell": cell, "row_count": 2, "statistics_status": "computed", "export_available": True,
                "stats_in_rows": False, "extract_unique": False, "order_statistics": False, "fields": ["Value"],
                "statistics": [2, 3], "splitter_height": None, "field_stats_truncated": False, "warnings": [],
                "field_stats": [{"name": "Value", "data_type": 4, "data_kind": 1, "values": {"Min": 20, "Max": 22}}],
            }),
            operation("dock_visualizer_cube_filters", "visualizer.cube_filters", "filters",
                      {**cube, "action": "read", "dimension": "Region"}, {
                **received, "dimensions": [{"name": "Region", "axis": "rows", "checked_count": 2}],
                "values": {"total": 2, "offset": 0, "items_truncated": False, "match": None, "search_matches": 0,
                           "items": [{"index": 0, "label": "North", "value": "North", "checked": True},
                                     {"index": 1, "label": "South", "value": "South", "checked": True}]},
            }),
            event("dock_canvas_ports_read", {}, {"status": "SUCCEEDED", "output": {}}),
        ]

    def test_compares_records_statistics_and_filters(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_requires_filters(self):
        self.events.pop(-2)
        self.assert_rejected("cube-filters")

    def test_rejects_statistics_from_another_cell(self):
        state = self.events[2]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["cell"]["row_index"] = 1
        state["output"] = json.dumps(receipt)
        self.assert_rejected("cube-statistics")

    def test_rejects_output_save(self):
        self.reject_save("save", 1)

    def test_rejects_output_save_as(self):
        self.reject_save("save_as", 1)

    def test_rejects_drag(self):
        self.reject_tool("dock_ui_action", {"action": {"verb": "drag"}})

    def test_rejects_scenario_link(self):
        self.reject_tool("dock_scenario_link", {})

    def test_rejects_action_run_link(self):
        self.reject_tool("dock_action_run", {"action_key": "scenario.link"})

    def test_rejects_dimension_mutation(self):
        self.reject_tool("dock_visualizer_cube_filters", {"action": "dimension_values", "dimension": "Region"})

    def test_rejects_clipboard_write_disguised_as_read(self):
        self.reject_tool("dock_visualizer_cube_filters", {"action": "read", "dimension": "Region", "copy_selected": True})

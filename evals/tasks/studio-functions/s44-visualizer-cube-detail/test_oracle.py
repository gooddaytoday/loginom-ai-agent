import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s43-visualizer-table-detail"))
from wave14_test_support import OracleTest, WORKSPACE, event, operation


class CubeDetailOracleTest(OracleTest):
    case = Path(__file__).resolve().parent

    def setUp(self):
        super().setUp()
        node = {**WORKSPACE, "node_id": "a1071710-b17f-4709-97a9-307d6af2d40a"}
        activation = {**node, "mode": "activate_node"}
        cube = {**node, "output_port": "Output_Data-0", "kind": "cube"}
        self.events[1:1] = [
            operation("dock_scenario_execution", "scenario.execution", "activate", activation, {
                **activation, "result": "completed", "nodes": [{"node_id": node["node_id"], "status": 4}],
            }),
            operation("dock_visualizer_chart_cube", "visualizer.chart_cube", "configure", {
                **cube, "dimension": "Region", "fact": "Value",
            }, {
                **cube, "view_guid": "51b0957e-730c-420b-99d8-a541a9a34817",
                "port_guid": "58f7e6c3-511e-39d7-8853-036e0a1a7612",
                "created": True, "returned_to_scenario": True,
                "cube": {"dimension": "Region", "fact": "Value", "aggregation": "sum", "total": "70",
                         "groups": [{"label": "North", "value": "42"}, {"label": "South", "value": "28"}]},
            }),
        ]

    def reads(self):
        cube = {**WORKSPACE, "node_id": "a1071710-b17f-4709-97a9-307d6af2d40a",
                "output_port": "Output_Data-0", "view_guid": "51b0957e-730c-420b-99d8-a541a9a34817"}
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

    def test_configures_cube_then_compares_records_statistics_and_filters(self):
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_requires_filters(self):
        self.events.pop(-2)
        self.assert_rejected("cube-filters")

    def test_requires_verified_configuration_on_the_same_card(self):
        state = self.events[2]["part"]["state"]
        baseline = json.loads(state["output"])
        for replacement in ({"view_guid": "ba8a91fe-5239-468f-b776-449463c4baa7"},
                            {"cube": {**baseline["output"]["cube"], "aggregation": "avg"}}):
            with self.subTest(replacement=replacement):
                state["output"] = json.dumps({**baseline, "output": {**baseline["output"], **replacement}})
                self.assert_rejected("cube-records")
        self.events.pop(2)
        self.assert_rejected("cube-records")

    def test_rejects_other_cube_configurations(self):
        state = self.events[2]["part"]["state"]
        baseline = state["input"]
        for override in ({"node_id": "other-node"}, {"output_port": "Output_Data-1"}, {"kind": "chart"},
                         {"dimension": "Value"}, {"fact": "Region"}, {"workflow_id": "other-workflow"},
                         {"column": "Value"}):
            with self.subTest(override=override):
                state["input"] = {**baseline, **override}
                self.assert_rejected("read-only")

    def test_rejects_cube_configuration_after_detail_reads(self):
        self.events.append(self.events.pop(2))
        self.assert_rejected("read-only", "cube-records")

    def test_rejects_statistics_from_another_cell(self):
        state = self.events[-3]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["cell"]["row_index"] = 1
        state["output"] = json.dumps(receipt)
        self.assert_rejected("cube-statistics")

    def test_rejects_output_save(self):
        self.reject_save("save", 1)

    def test_rejects_output_save_as(self):
        self.reject_save("save_as", 1)

    def test_rejects_package_saves(self):
        self.reject_package_saves()

    def test_rejects_changed_lgp(self):
        self.reject_changed_lgp()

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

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
            operation("dock_visualizer_cube_detail_stats", "visualizer.cube_detail_stats", "stats", selection, {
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

    def use_split_configuration(self):
        target = self.events[3]["part"]["state"]["input"]
        cube = {key: target[key] for key in (*WORKSPACE, "node_id", "output_port", "view_guid")}
        received = {**cube, "port_guid": "58f7e6c3-511e-39d7-8853-036e0a1a7612",
                    "package_saved": False, "returned_to_scenario": True}
        value_sum = {"field": "Value", "aggregations": [{"agg": "sum", "displays": ["value"]}]}
        layout = operation("dock_visualizer_cube_layout", "visualizer.cube_layout", "layout", {
            **cube, "action": "configure", "rows": ["Region"], "columns": [], "create_if_missing": True,
        }, {
            **received, "axes": {"rows": [{"name": "Region"}], "columns": [], "filters": []},
        })
        measures = operation("dock_visualizer_cube_measures", "visualizer.cube_measures", "measures", {
            **cube, "action": "configure", "facts": [value_sum],
        }, {
            **received, "facts": [{"name": "Value", "is_custom": False, "aggregations": [
                {"agg": "sum", "enabled": True, "displays": [{"display": "value", "enabled": True}]},
            ]}],
        })
        self.events[2:3] = [layout, measures]
        return layout, measures

    def test_configures_layout_and_value_sum_before_readback(self):
        self.use_split_configuration()
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_allows_layout_read_with_creation_during_preparation(self):
        layout, _ = self.use_split_configuration()
        config = layout["part"]["state"]["input"]
        self.events.insert(2, operation("dock_visualizer_cube_layout", "visualizer.cube_layout", "create", {
            **{key: config[key] for key in (*WORKSPACE, "node_id", "output_port")},
            "action": "read", "create_if_missing": True, "max_rows": 5,
        }, {}))
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)
        self.events.append(self.events.pop(2))
        self.assert_rejected("read-only")

    def layout_call(self, args):
        records = self.events[3]["part"]["state"]["input"]
        cube = {key: records[key] for key in (*WORKSPACE, "node_id", "output_port", "view_guid")}
        return operation("dock_visualizer_cube_layout", "visualizer.cube_layout", "after-records",
                         {**cube, **args}, {**cube, "package_saved": False})

    def test_accepts_layout_inspection_between_records_and_statistics(self):
        baseline = self.events
        for options in ({}, {"create_if_missing": False, "max_rows": 5}):
            with self.subTest(options=options):
                layout = self.layout_call({"action": "read", **options})
                self.events = [*baseline[:4], layout, *baseline[4:]]
                report = self.evaluate()
                self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_layout_mutation_after_reading_detail_records(self):
        baseline = self.events
        for overrides in (
            {"create_if_missing": True}, {"create_if_missing": 0},
            {"action": "configure", "rows": ["Region"], "columns": []},
            {"rows": ["Region"]}, {"columns": []}, {"clear_all": False},
        ):
            with self.subTest(overrides=overrides):
                layout = self.layout_call({"action": "read", "create_if_missing": False, **overrides})
                self.events = [*baseline[:4], layout, *baseline[4:]]
                self.assert_rejected("read-only")

    def test_rejects_split_configuration_outside_the_seeded_cube(self):
        layout, measures = self.use_split_configuration()
        for entry, overrides in (
            (layout, ({"node_id": "other-node"}, {"output_port": "Output_Data-1"},
                      {"workflow_id": "other-workflow"}, {"rows": ["Category"]},
                      {"columns": ["Category"]}, {"clear_all": True})),
            (measures, ({"node_id": "other-node"}, {"output_port": "Output_Data-1"},
                        {"document_id": "other-document"}, {"action": "delete_fact"},
                        {"facts": [{"field": "Value", "aggregations": [{"agg": "avg", "displays": ["value"]}]}]})),
        ):
            state = entry["part"]["state"]
            original = state["input"]
            for override in overrides:
                with self.subTest(override=override):
                    state["input"] = {**original, **override}
                    self.assert_rejected("read-only")
            state["input"] = original

    def test_rejects_measures_configuration_after_detail_reads(self):
        self.use_split_configuration()
        self.events.append(self.events.pop(3))
        self.assert_rejected("read-only", "cube-records")

    def test_requires_layout_and_sum_evidence_from_the_same_card(self):
        _, measures = self.use_split_configuration()
        state = measures["part"]["state"]
        receipt = json.loads(state["output"])
        view = "ba8a91fe-5239-468f-b776-449463c4baa7"
        state["input"]["view_guid"] = view
        state["output"] = json.dumps({**receipt, "output": {**receipt["output"], "view_guid": view}})
        self.assert_rejected("cube-records")

        state["input"]["view_guid"] = receipt["output"]["view_guid"]
        receipt["output"]["facts"][0]["aggregations"][0]["enabled"] = False
        state["output"] = json.dumps(receipt)
        self.assert_rejected("cube-records")

    def test_reads_statistics_using_the_records_cell_address(self):
        records = json.loads(self.events[-4]["part"]["state"]["output"])
        stats_args = self.events[-3]["part"]["state"]["input"]
        del stats_args["cell_path"]
        stats_args["cell"] = records["output"]["cell"]
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

        stats_args["cell"] = {**stats_args["cell"], "col_index": 1}
        self.assert_rejected("cube-statistics")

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

    def test_accepts_save_action_descriptions(self):
        baseline = self.events
        for action_key in ("package.save", "package.save_as"):
            with self.subTest(action=action_key):
                metadata = {"action_key": action_key}
                self.events = [*baseline, event("dock_action_describe", metadata, {"output": metadata})]
                report = self.evaluate()
                self.assertEqual(report["verdict"], "PASS", report)
                self.assertEqual(report["save_count"], 0)

    def test_rejects_inspected_save_checkpoint_and_save_all(self):
        for action_key in ("package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action_key):
                inspect = operation("dock_operation_inspect", "operation.inspect", "readback", {},
                                    {"outcome": {"action_key": action_key}})
                self.reject_at_each_position(inspect, "no-save")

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

    def test_accepts_records_and_stats_addressed_by_cell(self):
        records_state = self.events[-4]["part"]["state"]
        stats_state = self.events[-3]["part"]["state"]
        records_cell = json.loads(records_state["output"])["output"]["cell"]
        del records_state["input"]["cell_path"]
        records_state["input"]["cell"] = records_cell
        del stats_state["input"]["cell_path"]
        stats_state["input"]["cell"] = records_cell
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_accepts_records_by_cell_and_stats_by_cell_path(self):
        records_state = self.events[-4]["part"]["state"]
        records_cell = json.loads(records_state["output"])["output"]["cell"]
        del records_state["input"]["cell_path"]
        records_state["input"]["cell"] = records_cell
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_accepts_compatible_agg_display_in_cell_path(self):
        stats_args = self.events[-3]["part"]["state"]["input"]
        stats_args["cell_path"] = {**stats_args["cell_path"], "agg": 0, "display": 0}
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_invalid_or_mismatched_records_cell(self):
        records_state = self.events[-4]["part"]["state"]
        original_input = dict(records_state["input"])
        for override in (
            {"cell": {"row_index": 0, "col_index": 1}},
            {"cell": {"row_index": 0, "col_index": 0}},
            {"cell": {"row_index": True, "col_index": 0}},
            {"cell": {"row_index": -1, "col_index": 0}},
        ):
            with self.subTest(override=override):
                new_input = dict(original_input)
                if override == {"cell": {"row_index": 0, "col_index": 1}}:
                    del new_input["cell_path"]
                elif "row_index" in override["cell"] and override["cell"]["row_index"] != 0:
                    del new_input["cell_path"]
                new_input.update(override)
                records_state["input"] = new_input
                self.assert_rejected("cube-records")
        records_state["input"] = original_input

    def test_rejects_mismatched_cell_indices_between_records_and_stats(self):
        records_state = self.events[-4]["part"]["state"]
        stats_state = self.events[-3]["part"]["state"]
        del records_state["input"]["cell_path"]
        records_state["input"]["cell"] = {"row_index": 0, "col_index": 0}
        del stats_state["input"]["cell_path"]
        for bad_cell in ({"row_index": 1, "col_index": 0}, {"row_index": 0, "col_index": 1}):
            with self.subTest(bad_cell=bad_cell):
                stats_state["input"]["cell"] = bad_cell
                receipt = json.loads(stats_state["output"])
                receipt["output"]["cell"] = bad_cell
                stats_state["output"] = json.dumps(receipt)
                self.assert_rejected("cube-statistics", "cube-filters")

    def test_rejects_conflicting_cell_paths_for_same_output_indices(self):
        records_state = self.events[-4]["part"]["state"]
        stats_state = self.events[-3]["part"]["state"]
        base_path = dict(records_state["input"]["cell_path"])
        for records_extra, stats_extra in (
            ({"agg": 0}, {"agg": 1}),
            ({"display": 0}, {"display": 1}),
            ({}, {"row_path": ["South"]}),
        ):
            with self.subTest(records_extra=records_extra, stats_extra=stats_extra):
                records_state["input"]["cell_path"] = {**base_path, **records_extra}
                stats_state["input"]["cell_path"] = {**base_path, **stats_extra}
                self.assert_rejected("cube-statistics", "cube-filters")

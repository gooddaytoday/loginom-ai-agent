import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from wave14_test_support import OracleTest, WORKSPACE, event, operation


NODE = "8fd9786c-4138-4897-9cfc-aa317ac78133"
TARGET = {
    **WORKSPACE, "node_id": NODE,
    "output_port": "Output_Data-0", "view_guid": "03bc0ddb-75ca-4780-8d0b-d49cc1ced556",
}
ACTIVATION = {**WORKSPACE, "operation_id": "activate", "node_id": NODE, "mode": "activate_node"}


def tool_error(entry):
    state = entry["part"]["state"]
    state["status"] = "error"
    state["error"] = state.pop("output")
    return entry


def inactive_detail():
    return tool_error(operation(
        "dock_visualizer_table_detail", "visualizer.table.detail", "detail-check",
        {**TARGET, "action": "read"}, {"package_saved": False},
        status="NOT_APPLIED", error="VISUALIZER_INACTIVE",
    ))


def confirmed_activation():
    return operation(
        "dock_scenario_execution", "scenario.execution", "activate",
        {**ACTIVATION, "confirm_external_effects": True},
        {**ACTIVATION, "result": "completed", "nodes": [{"node_id": NODE, "status": 4}]},
    )


class TableDetailOracleTest(OracleTest):
    case = Path(__file__).resolve().parent

    def reads(self):
        return [
            operation("dock_visualizer_table_detail", "visualizer.table.detail", "details",
                      {**TARGET, "action": "read"}, {
                **TARGET, "port_guid": "58f7e6c3-511e-39d7-8853-036e0a1a7612",
                "open": False, "show_labels": True, "show_names": False, "row_count": 4,
                "selected_row": None, "rows": [], "rows_total": 0, "rows_truncated": False,
                "returned_to_scenario": True, "package_saved": False,
            }),
            operation("dock_visualizer_table_manage", "visualizer.table.manage", "report",
                      {**TARGET, "action": "report_show"}, {},
                      status="NOT_APPLIED", error="TABLE_REPORT_NOT_FOUND"),
            event("dock_canvas_ports_read", {}, {"status": "SUCCEEDED", "output": {}}),
        ]

    def test_reads_panel_state_and_unplaced_report(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_activates_only_the_seeded_importer_before_reading(self):
        self.events.insert(1, confirmed_activation())
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_accepts_activation_after_inactive_detail_refusal(self):
        tool_error(self.events[2])
        self.events[1:1] = [
            inactive_detail(),
            tool_error(operation(
                "dock_scenario_execution", "scenario.execution", "activate", ACTIVATION, {},
                status="NOT_APPLIED", error="EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED",
            )),
            confirmed_activation(),
        ]
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_rejects_activation_outside_preparation(self):
        self.reject_tool("dock_scenario_execution", ACTIVATION)

    def test_rejects_activation_after_successful_detail_or_report_lookup(self):
        baseline = self.events
        detail, report = baseline[1:3]
        for prior in (detail, report):
            with self.subTest(tool=prior["part"]["tool"]):
                other_read = report if prior is detail else detail
                self.events = [baseline[0], prior, confirmed_activation(), other_read, *baseline[3:]]
                self.assert_rejected("read-only")

    def test_rejects_activation_after_unverified_detail_refusal(self):
        refusal = inactive_detail()
        state = refusal["part"]["state"]
        receipt = json.loads(state["error"])
        self.events[1:1] = [refusal, confirmed_activation()]
        for override in (
            {"error": {"code": "VISUALIZER_PREFLIGHT"}}, {"status": "FAILED"}, {"phase": "unverified"},
            {"effect_possible": True}, {"cleanup_complete": False}, {"output": {"package_saved": True}},
            {"operation_id": "another-operation"}, {"action_key": "visualizer.cube_filters"},
        ):
            with self.subTest(override=override):
                state["error"] = json.dumps({**receipt, **override})
                self.assert_rejected("read-only")
        state["error"] = "VISUALIZER_INACTIVE"
        self.assert_rejected("read-only")

    def test_rejects_activation_after_detail_refusal_for_another_target(self):
        refusal = inactive_detail()
        args = refusal["part"]["state"]["input"]
        self.events[1:1] = [refusal, confirmed_activation()]
        for key, value in (("node_id", "other-node"), ("view_guid", "other-view"),
                           ("output_port", "other-port"), ("document_id", "other-document"),
                           ("workflow_id", "other-workflow")):
            with self.subTest(key=key):
                original = args[key]
                args[key] = value
                try:
                    self.assert_rejected("read-only")
                finally:
                    args[key] = original

    def test_rejects_broader_execution_before_reading(self):
        for override in ({"node_id": "other-node"}, {"mode": "activate_from"}, {"mode": "activate_all"},
                         {"workflow_id": "other-workflow"}, {"document_id": "other-document"},
                         {"confirm_external_effects": 1}, {"confirm_external_effects": "true"}):
            with self.subTest(override=override):
                self.events.insert(1, event("dock_scenario_execution", {**ACTIVATION, **override}, {}))
                try:
                    self.assert_rejected("read-only")
                finally:
                    self.events.pop(1)

    def test_accepts_studio_not_applied_receipt_in_tool_error(self):
        state = self.events[-2]["part"]["state"]
        state["status"] = "error"
        state["error"] = state.pop("output")
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_unconfirmed_report_errors(self):
        state = self.events[-2]["part"]["state"]
        state["status"] = "error"
        receipt = json.loads(state.pop("output"))
        for override in (
            {"operation_id": "another-operation"}, {"action_key": "visualizer.cube_filters"},
            {"status": "FAILED"}, {"phase": "unverified"}, {"effect_possible": True},
            {"cleanup_complete": False}, {"error": {"code": "VISUALIZER_PREFLIGHT"}},
            {"output": None}, {"output": {"in_reports": True}},
        ):
            with self.subTest(override=override):
                state["error"] = json.dumps({**receipt, **override})
                self.assert_rejected("table-reports")
        state["error"] = "TABLE_REPORT_NOT_FOUND"
        self.assert_rejected("table-reports")

    def test_requires_report_lookup(self):
        self.events.pop(-2)
        self.assert_rejected("table-reports")

    def test_requires_the_seeded_row_count(self):
        state = self.events[1]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["row_count"] = 3
        state["output"] = json.dumps(receipt)
        self.assert_rejected("table-detail")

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

    def test_rejects_fractional_and_inspected_saves(self):
        for key in ("save", "save_as"):
            for count in (0.5, 1):
                with self.subTest(key=key, count=count):
                    self.reject_save(key, count)
                    self.reject_at_each_position(
                        event("dock_operation_inspect", {"operation_id": "inspected"}, {
                            "status": "SUCCEEDED", "output": {"outcome": {"output": {key: count}}},
                        }),
                        "no-save",
                    )
        for action in ("package.save", "package.save_as"):
            with self.subTest(action=action):
                self.reject_at_each_position(
                    event("dock_operation_inspect", {"operation_id": "inspected"}, {
                        "status": "SUCCEEDED", "output": {"outcome": {"action_key": action, "output": {}}},
                    }),
                    "no-save",
                )

    def test_booleans_and_nonpositive_save_counters_are_not_save_evidence(self):
        self.events.append(event("dock_operation_inspect", {"operation_id": "inspected"}, {
            "status": "SUCCEEDED",
            "output": {"save": True, "save_as": -0.5, "outcome": {"action_key": "visualizer.table.detail",
                       "output": {"save": False, "save_as": 0.0}}},
        }))
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)
        self.assertEqual(report["save_count"], 0)

    def test_rejects_other_save_markers(self):
        for key, value in (("save_count", 1), ("save_as_count", 1), ("package_saved", True), ("save_completed", True)):
            with self.subTest(key=key):
                self.reject_save(key, value)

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

    def test_rejects_node_edit(self):
        self.reject_tool("dock_node_apply", {**WORKSPACE, "target": {"node_id": NODE}, "finish": "done"})

    def test_rejects_table_report_mutation(self):
        self.reject_tool("dock_visualizer_table_manage", {"action": "report_add"})

    def test_rejects_table_read_that_creates_a_card(self):
        self.reject_tool("dock_visualizer_table", {"action": "read", "create_if_missing": True})

    def test_allows_ports_inspect_passive_and_with_port_suffix(self):
        for args in (
            {**WORKSPACE, "node_id": NODE},
            {**WORKSPACE, "node_id": NODE, "port_suffix": "Output_Data-0"},
        ):
            with self.subTest(args=args):
                self.events.append(operation(
                    "dock_ports_inspect", "scenario.ports.inspect", "ports", args,
                    {**args, "package_saved": False},
                ))
                try:
                    report = self.evaluate()
                    self.assertEqual(report["verdict"], "PASS", report)
                    self.assertEqual(report["save_count"], 0)
                    self.assertTrue(report["lgp_unchanged"])
                finally:
                    self.events.pop()

    def test_rejects_unlisted_port_tools_and_ports_inspect_save_evidence(self):
        self.reject_tool("dock_ports_edit", {**WORKSPACE, "node_id": NODE})
        self.reject_tool("dock_canvas_nodes_commands", {"action": "delete"})
        self.events.append(operation(
            "dock_ports_inspect", "scenario.ports.inspect", "ports-save",
            {**WORKSPACE, "node_id": NODE}, {**WORKSPACE, "node_id": NODE, "package_saved": True},
        ))
        self.assert_rejected("no-save")

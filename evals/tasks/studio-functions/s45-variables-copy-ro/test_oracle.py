import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s43-visualizer-table-detail"))
from wave14_test_support import OracleTest, WORKSPACE, event, operation


class VariablesCopyOracleTest(OracleTest):
    case = Path(__file__).resolve().parent

    def reads(self):
        def read_port(port, region, rate):
            rows = [
                {"name": "Region", "source_port": port,
                 "cell": {"type": "string", "value": region, "precision": "exact", "is_null": False}},
                {"name": "Rate", "source_port": port,
                 "cell": {"type": "real", "value": rate, "precision": "exact", "is_null": False}},
            ]
            return operation("dock_scenario_variable_read", "scenario.variable.read", f"port-{port}",
                             {**WORKSPACE, "port": port, "names": ["Region", "Rate"]},
                             {**WORKSPACE, "port": port, "variables": rows, "package_saved": False})

        document = {"document_id": WORKSPACE["document_id"]}
        return [
            operation("dock_package_variable_list", "package.variable.list", "list", document, {
                **document, "commands": {"copy": True}, "rows": [
                    {"name": "Region", "type": "string", "index": 0, "is_null": False},
                    {"name": "Rate", "type": "float", "index": 1, "is_null": False},
                ],
            }),
            read_port(3, "Север", 0.125),
            read_port(4, "Урал", 0.125),
            event("dock_canvas_ports_read", {}, {"status": "SUCCEEDED", "output": {}}),
        ]

    def test_reads_inventory_and_both_endpoints(self):
        self.assertEqual(self.evaluate()["verdict"], "PASS")

    def test_matches_variable_names_case_insensitively(self):
        for entry in self.events[2:4]:
            entry["part"]["state"]["input"]["names"] = ["region", "rate"]
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_rows_for_unrequested_names(self):
        source_read = self.events[2]["part"]["state"]
        source_read["input"]["names"] = ["Region"]
        self.assert_rejected("copy-readback")

    def test_requires_variable_names_in_request(self):
        self.events[2]["part"]["state"]["input"].pop("names")
        self.assert_rejected("copy-readback")

    def test_requires_returned_rows_for_requested_names(self):
        state = self.events[2]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["variables"].pop()
        state["output"] = json.dumps(receipt)
        self.assert_rejected("copy-readback")

    def test_opens_the_seeded_module_for_inspection(self):
        self.events.insert(1, operation("dock_module_scenario_open", "module.scenario.open", "open-check",
                                        {"module_label": "Проверка"}, {
                                            "document_id": WORKSPACE["document_id"],
                                            "workflow_ref": {"workflow_id": WORKSPACE["workflow_id"]},
                                        }))
        report = self.evaluate()
        self.assertEqual(report["verdict"], "PASS", report)

    def test_rejects_opening_another_module(self):
        self.reject_tool("dock_module_scenario_open", {"operation_id": "other", "module_label": "Другой"})

    def test_requires_target_readback(self):
        self.events.pop(-2)
        self.assert_rejected("copy-readback")

    def test_rejects_a_different_copy_value(self):
        state = self.events[-2]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["variables"][1]["cell"]["value"] = 1.25
        state["output"] = json.dumps(receipt)
        self.assert_rejected("copy-readback")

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

    def test_rejects_drag(self):
        self.reject_tool("dock_ui_action", {"action": {"verb": "drag"}})

    def test_rejects_scenario_link(self):
        self.reject_tool("dock_scenario_link", {})

    def test_rejects_action_run_link(self):
        self.reject_tool("dock_action_run", {"action_key": "scenario.link"})

    def test_rejects_copy_operation(self):
        self.reject_tool("dock_variables_copy", {"conflict_policy": "replace", "variable_names": ["Rate"]})

    def test_rejects_in_memory_execution(self):
        self.reject_tool("dock_scenario_execution", {
            **WORKSPACE, "operation_id": "activate", "node_id": "existing-node", "mode": "activate_node",
        })

    def test_rejects_changed_lgp(self):
        self.reject_changed_lgp()

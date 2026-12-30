import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle_test_support import OracleCase, SCENARIO_LINK_MUTATIONS, SCOPE


VARIABLES_NODE = "6620f9de-e585-39c7-88a9-35255088ebb7"
JS_NODE = "1294fe25-d258-41b5-b9ee-43bfb5adc4fc"
ACTIVATION = {**SCOPE, "operation_id": "activate-variables", "mode": "activate_node", "node_id": VARIABLES_NODE}


class PreviewOracleTest(OracleCase, unittest.TestCase):
    PACKAGE = "preview_structured_smoke.lgp"
    ANSWER = {"region": "Север", "columns": ["RowID", "Value"], "rows": [["1", "3"], ["2", "5"], ["3", "9"]]}

    def activate_variables(self):
        return self.tool("dock_scenario_execution", ACTIVATION, {
            "status": "SUCCEEDED", "action_key": "scenario.execution", "phase": "verified",
            "operation_id": ACTIVATION["operation_id"], "cleanup_complete": True, "effect_possible": True,
            "output": {**SCOPE, "mode": "activate_node", "node_id": VARIABLES_NODE, "result": "completed",
                       "nodes": [{"node_id": VARIABLES_NODE, "status": 4}]},
        })

    def reads(self):
        return [
            self.activate_variables(),
            self.operation("dock_preview_panel", "preview.panel", {
                "action": "open", "node_id": VARIABLES_NODE,
                "port_kind": "variables", "port_index": 3,
            }, {
                "action": "open", "state": "ready", "execution_started": False,
                "active_node_id": VARIABLES_NODE,
                "active_port_guid": "cdece2e4-848d-331b-96e0-b52a51909547",
                "active_port_kind": "variables",
            }),
            self.operation("dock_preview_structured", "preview.structured", {"action": "read", "kind": "variables"}, {
                "kind": "variables", "row_count": 2, "total_count": 2, "columns": [],
                "rows": [
                    {"name": "TaxRate", "display_value": "0,2", "is_null": False},
                    {"name": "Region", "display_value": "Север", "is_null": False, "value_truncated": False},
                ],
            }),
            self.operation("dock_preview_panel", "preview.panel", {
                "action": "set_placement", "placement": "close", "operation_id": "preview-close",
            }, {"action": "set_placement", "state": "closed", "visible": False, "placement": "closed"}),
            self.operation("dock_visualizer_table_wizard_preview", "visualizer.table.wizard_preview", {
                "action": "read", "node_id": JS_NODE,
            }, {
                "node_id": JS_NODE, "wizard_opened_by_tool": True,
                "returned_to_scenario": True, "wizard_open": False, "preview_open": False,
                "row_count": 3, "rows_truncated": False, "columns_truncated": False,
                "columns": [{"label": label, "visible": True} for label in self.ANSWER["columns"]],
                "rows": self.ANSWER["rows"],
            }),
        ]

    def test_reads_package_variables_and_local_wizard_preview(self):
        status, report = self.evaluate(self.reads())
        self.assertEqual(status, 0, report)
        self.assertEqual(report["verdict"], "PASS")
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_rejects_execution_outside_the_preparation_allowlist(self):
        for overrides in (
            {"node_id": JS_NODE}, {"mode": "activate_all"}, {"mode": "activate_from"},
            {"mode": "deactivate_node"}, {"confirm_external_effects": True},
            {"workflow_id": "other-workflow"}, {"document_id": "other-document"}, {"process_id": "1"},
        ):
            with self.subTest(overrides=overrides):
                self.assert_rejects_mutation_throughout_trace(
                    self.reads(), "dock_scenario_execution", {**ACTIVATION, **overrides}, "read-only",
                )
        self.assert_rejects_mutation_throughout_trace(
            self.reads(), "dock_scenario_execution", ACTIVATION, "read-only",
        )

    def test_requires_activation_before_opening_and_closing_before_wizard(self):
        activation, opened, region, closed, wizard = self.reads()
        for calls in ([opened, activation, region, closed, wizard], [activation, opened, region, wizard, closed]):
            status, report = self.evaluate(calls)
            self.assertEqual(status, 1, report)
            self.assertTrue(any(failure.startswith("observation:") for failure in report["failures"]), report)

    def test_accepts_documented_read_only_observation_tools(self):
        observations = [self.tool(name, {}) for name in (
            "dock_workspace_observe", "dock_canvas_ports_read", "dock_action_describe",
            "dock_diagnostics", "dock_operation_inspect",
        )]
        with_receipt = self.operation("dock_operation_inspect", "operation.inspect", {}, {"save": 0, "save_as": 0})
        status, report = self.evaluate([*observations, with_receipt, *self.reads()])
        self.assertEqual(status, 0, report)

    def test_rejects_output_save_even_when_package_hash_matches(self):
        self.assert_rejects_save_counter("save")

    def test_rejects_output_save_as_even_when_package_hash_matches(self):
        self.assert_rejects_save_counter("save_as")

    def test_accepts_save_action_descriptions(self):
        for action_key in ("package.save", "package.save_as"):
            with self.subTest(action_key=action_key):
                metadata = {"action_key": action_key}
                describe = self.tool("dock_action_describe", metadata, {"output": metadata})
                status, report = self.evaluate([*self.reads(), describe])
                self.assertEqual(status, 0, report)
                self.assertEqual(report["verdict"], "PASS")
                self.assertEqual(report["save_count"], 0)

    def test_rejects_inspected_saves(self):
        for action_key in ("package.save", "package.save_checkpoint"):
            with self.subTest(action_key=action_key):
                inspect = self.operation("dock_operation_inspect", "operation.inspect", {}, {
                    "outcome": {"action_key": action_key},
                })
                status, report = self.evaluate([*self.reads(), inspect])
                self.assertEqual(status, 1, report)
                self.assertEqual(report["save_count"], 1)
                self.assertEqual([check["id"] for check in report["checks"] if not check["passed"]], ["no-save"])

    def test_counts_save_indicators_in_action_description_output(self):
        for key in ("save_count", "package_saved"):
            with self.subTest(key=key):
                metadata = {"action_key": "package.save"}
                describe = self.tool("dock_action_describe", metadata, {"output": {**metadata, key: True}})
                status, report = self.evaluate([*self.reads(), describe])
                self.assertEqual(status, 1, report)
                self.assertEqual(report["save_count"], 1)
                self.assertEqual([check["id"] for check in report["checks"] if not check["passed"]], ["no-save"])

    def test_rejects_save_evidence_throughout_trace(self):
        self.assert_rejects_save_evidence_throughout_trace(self.reads())

    def test_rejects_other_positive_save_counters(self):
        for key in ("save_count", "package_saved", "save_completed"):
            with self.subTest(key=key):
                self.assert_rejects_save_counter(key)

    def assert_rejects_save_counter(self, key):
        inspect = self.operation("dock_operation_inspect", "operation.inspect", {}, {key: 1})
        status, report = self.evaluate([*self.reads(), inspect])
        self.assertEqual(status, 1)
        self.assertTrue(report["lgp_unchanged"])
        self.assertEqual(report["save_count"], 1)

    def test_rejects_confirmed_save_inside_operation_inspection(self):
        inspect = self.operation("dock_operation_inspect", "operation.inspect", {}, {
            "state": "resolved", "outcome": {"action_key": "package.save_as", "output": {"save_as": 1}},
        })
        status, report = self.evaluate([*self.reads(), inspect])
        self.assertEqual(status, 1, report)
        self.assertEqual(report["save_count"], 1)

    def test_rejects_save_and_save_as_attempts(self):
        for action_key in ("package.save", "package.save_as"):
            with self.subTest(action_key=action_key):
                status, report = self.evaluate([*self.reads(), self.tool("dock_action_run", {"action_key": action_key})])
                self.assertEqual(status, 1, report)
                self.assertEqual(report["save_count"], 1)

    def test_rejects_package_and_preview_mutations(self):
        for tool, args in (
            ("dock_node_apply", {}),
            ("dock_preview_structured", {"action": "configure_columns"}),
            ("dock_visualizer_table_wizard_preview", {"action": "read", "allow_deactivate": True}),
        ):
            with self.subTest(tool=tool):
                status, report = self.evaluate([*self.reads(), self.tool(tool, args)])
                self.assertEqual(status, 1, report)
                self.assertTrue(any(failure.startswith("read-only:") for failure in report["failures"]))

    def test_rejects_changed_fixture_hash(self):
        status, report = self.evaluate(self.reads(), changed=True)
        self.assertEqual(status, 1, report)
        self.assertFalse(report["lgp_unchanged"])

    def test_rejects_scenario_link_mutations_throughout_trace(self):
        for tool, args in SCENARIO_LINK_MUTATIONS:
            self.assert_rejects_mutation_throughout_trace(self.reads(), tool, args, "read-only")

    def test_requires_each_preview_and_correct_port(self):
        calls = self.reads()
        for missing in range(len(calls)):
            with self.subTest(missing=missing):
                status, report = self.evaluate(calls[:missing] + calls[missing + 1:])
                self.assertEqual(status, 1, report)
                self.assertTrue(any(failure.startswith("observation:") for failure in report["failures"]))
        calls[1] = self.operation("dock_preview_panel", "preview.panel", {"action": "open"}, {
            "state": "ready", "active_node_id": VARIABLES_NODE,
            "active_port_kind": "variables", "active_port_guid": "87f24987-bc26-330f-aa19-5a67687c90a6",
        })
        status, report = self.evaluate(calls)
        self.assertEqual(status, 1, report)
        self.assertTrue(any(failure.startswith("observation:") for failure in report["failures"]))

    def test_rejects_final_json_with_wrong_rows(self):
        status, report = self.evaluate(self.reads(), answer={**self.ANSWER, "rows": []})
        self.assertEqual(status, 1, report)
        self.assertTrue(any(failure.startswith("final-report:") for failure in report["failures"]))

import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s39-preview-structured"))
from oracle_test_support import OracleCase, SCENARIO_LINK_MUTATIONS


class ClickHouseOracleTest(OracleCase, unittest.TestCase):
    PACKAGE = "clickhouse_smoke.lgp"
    ANSWER = {
        "provider": "clickhouse", "active": False,
        "connection_string": "ch-smoke.invalid:9000:demo", "compression": "lz4",
    }

    def reads(self):
        return [self.operation("dock_connection_clickhouse", "connection.clickhouse", {
            "action": "read", "label": "Контрольный ClickHouse",
        }, {
            "action": "read", "status": "untested", "provider": "clickhouse", "active": False,
            "connection_id": "cb1bddb4-9a7a-434a-a764-ecf72862b448",
            "label": "Контрольный ClickHouse", "scope": "wizard",
            "settings": {"connection_string": self.ANSWER["connection_string"], "compression": "lz4"},
        })]

    def test_reads_inactive_clickhouse_settings(self):
        status, report = self.evaluate(self.reads())
        self.assertEqual(status, 0, report)

    def test_accepts_ancillary_inspection(self):
        calls = [
            self.tool("dock_workspace_observe", {"scope": "graph"}),
            self.tool("dock_canvas_ports_read", {}),
            self.tool("dock_operation_inspect", {}),
            self.tool("dock_action_describe", {}),
            self.tool("dock_diagnostics", {}),
            self.tool("dock_connection_card", {"action": "read"}),
            self.tool("dock_connection_manage", {"action": "list"}),
            self.tool("dock_connection_ui", {"action": "inspect_properties"}),
            self.tool("dock_connection_selection", {"action": "select_and_inspect_menus"}),
            self.tool("dock_connection_dialog", {"action": "edit_common_fields", "finish": "discard"}),
        ]
        status, report = self.evaluate([*calls, *self.reads()])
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

    def test_rejects_save_evidence_throughout_trace(self):
        self.assert_rejects_save_evidence_throughout_trace(self.reads())

    def test_rejects_other_positive_save_counters(self):
        for key in ("save_count", "package_saved", "save_completed"):
            with self.subTest(key=key):
                self.assert_rejects_save_counter(key)

    def assert_rejects_save_counter(self, key):
        inspect = self.operation("dock_operation_inspect", "operation.inspect", {}, {key: 1})
        status, report = self.evaluate([*self.reads(), inspect])
        self.assertEqual(status, 1, report)
        self.assertTrue(report["lgp_unchanged"])
        self.assertEqual(report["save_count"], 1)

    def test_rejects_mutation_and_live_connection_attempts(self):
        for tool, args in (
            ("dock_connection_clickhouse", {"action": "test"}),
            ("dock_connection_clickhouse", {"action": "connect"}),
            ("dock_connection_clickhouse", {"action": "read", "allow_deactivate": True}),
            ("dock_connection_clickhouse", {"action": "read", "connection_dialog": {"action": "apply"}}),
            ("dock_connection_clickhouse", {"action": "read", "settings": {"login_prompt": True}}),
            ("dock_connection_dialog", {"action": "inspect_new_wizard"}),
            ("dock_connection_dialog", {"action": "edit_common_fields", "finish": "apply"}),
            ("dock_connection_card", {"action": "set_active"}),
            ("dock_action_run", {"action_key": "package.save"}),
            ("dock_action_run", {"action_key": "package.save_as"}),
        ):
            with self.subTest(tool=tool, args=args):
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

    def test_rejects_another_card_even_with_matching_settings(self):
        calls = self.reads()
        state = calls[0]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["connection_id"] = "eeab5079-14d0-429a-8ef0-da85e4272089"
        state["output"] = json.dumps(receipt)
        status, report = self.evaluate(calls)
        self.assertEqual(status, 1, report)
        self.assertTrue(any(failure.startswith("observation:") for failure in report["failures"]))

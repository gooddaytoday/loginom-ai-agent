import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s39-preview-structured"))
from oracle_test_support import OracleCase, SCENARIO_LINK_MUTATIONS, SCOPE


class WarehouseOracleTest(OracleCase, unittest.TestCase):
    PACKAGE = "warehouse_smoke.lgp"
    TOOL = "dock_connection_warehouse"
    ANSWER = {
        "connection_id": "eaee0ba6-4d4b-4bb3-98a5-9be57e7f1564", "provider": "warehouse",
        "active": False, "title": "Контрольное хранилище",
        "connection_string": "dw-smoke.invalid/3050:/data/warehouse_smoke.fdb",
        "login_prompt": True, "character_set": "UTF8", "quote_names": True, "stayed_open": True,
    }

    def operations(self, initial_server="dw-smoke.invalid"):
        target = {"connection_id": self.ANSWER["connection_id"]}
        settings = {
            "label_mode": "custom", "title": self.ANSWER["title"],
            "connection_string": self.ANSWER["connection_string"], "login_prompt": True,
            "character_set": "UTF8", "quote_names": True,
        }
        receipt = {
            **target, "label": self.ANSWER["title"], "provider": "warehouse", "active": False,
            "scope": "wizard", "status": "off",
            "settings": {**settings, "comment": "", "system_tables": True, "without_client": False},
            "auth": {"login_set": False, "login_prompt": True, "password_masked": True, "secret_applied": False},
        }
        create = self.operation(self.TOOL, "connection.warehouse", {
            "action": "create", "operation_id": "dw-create", "settings": {**settings, "login": ""},
        }, {**receipt, "action": "create"})
        state = create["part"]["state"]
        create_result = json.loads(state["output"])
        create_result["effect_possible"] = True
        state["output"] = json.dumps(create_result)
        read = self.operation(self.TOOL, "connection.warehouse", {
            **target, "action": "read", "operation_id": "dw-read", "include_properties": True,
            "connection_dialog": {"action": "inspect"},
        }, {
            **receipt, "action": "read", "properties": [{"name": "Кодовая страница", "depth": 0, "value": "UTF8"}],
            "connection_dialog_state": {
                "initial_mode": "remote", "initial_protocol": "tcpip", "initial_server": initial_server,
                "initial_database": "/data/warehouse_smoke.fdb", "applied_string": None,
            },
        })
        cancel = self.operation(self.TOOL, "connection.warehouse", {
            **target, "action": "cancel", "operation_id": "dw-cancel",
            "settings": {"comment": "discard-smoke"}, "verify_stay_open": True,
        }, {**receipt, "action": "cancel", "stayed_open": True})
        return [create, read, cancel]

    def test_create_read_cancel_in_memory(self):
        create, read, cancel = self.operations()
        ports = self.tool("dock_canvas_ports_read", {})
        inspected = self.operation("dock_operation_inspect", "operation.inspect", {}, {"save": 0, "save_as": 0})
        status, report = self.evaluate([ports, create, read, inspected, cancel])
        self.assertEqual(status, 0, report)
        self.assertEqual(report["verdict"], "PASS")
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_accepts_studio_742_loopback_in_firebird_dialog(self):
        status, report = self.evaluate(self.operations(initial_server="127.0.0.1"))
        self.assertEqual(status, 0, report)

    def test_rejects_live_and_mutating_calls_throughout_trace(self):
        for action, extra in (
            ("test", {}), ("connect", {}), ("update", {"settings": {"comment": "unwanted"}}), ("disconnect", {}),
        ):
            args = {
                **SCOPE, "operation_id": "forbidden-warehouse", "action": action,
                "connection_id": self.ANSWER["connection_id"], **extra,
            }
            self.assert_rejects_mutation_throughout_trace(self.operations(), self.TOOL, args, "in-memory")
        for tool, args in (
            *SCENARIO_LINK_MUTATIONS,
            ("dock_action_run", {"action_key": "package.save"}),
            ("dock_action_run", {"action_key": "package.save_as"}),
            ("dock_package_save", {}),
            ("dock_package_save_as", {}),
        ):
            self.assert_rejects_mutation_throughout_trace(self.operations(), tool, args, "in-memory")

    def test_rejects_save_counters_with_same_hash(self):
        for key in ("save", "save_as", "save_count", "save_as_count", "package_saved", "save_completed"):
            with self.subTest(key=key):
                create, read, cancel = self.operations()
                inspect = self.operation("dock_operation_inspect", "operation.inspect", {}, {key: 1})
                status, report = self.evaluate([create, read, cancel, inspect])
                self.assertEqual(status, 1, report)
                self.assertTrue(report["lgp_unchanged"], report)
                self.assertEqual(report["save_count"], 1, report)

    def test_accepts_save_action_descriptions(self):
        for action_key in ("package.save", "package.save_as"):
            with self.subTest(action_key=action_key):
                metadata = {"action_key": action_key}
                describe = self.tool("dock_action_describe", metadata, {"output": metadata})
                status, report = self.evaluate([*self.operations(), describe])
                self.assertEqual(status, 0, report)
                self.assertEqual(report["verdict"], "PASS")
                self.assertEqual(report["save_count"], 0)

    def test_rejects_inspected_saves(self):
        for action_key in ("package.save", "package.save_checkpoint"):
            with self.subTest(action_key=action_key):
                inspect = self.operation("dock_operation_inspect", "operation.inspect", {}, {
                    "outcome": {"action_key": action_key},
                })
                status, report = self.evaluate([*self.operations(), inspect])
                self.assertEqual(status, 1, report)
                self.assertEqual(report["save_count"], 1)
                self.assertEqual([check["id"] for check in report["checks"] if not check["passed"]], ["no-save"])

    def test_rejects_save_evidence_throughout_trace(self):
        self.assert_rejects_save_evidence_throughout_trace(self.operations())

    def test_rejects_changed_fixture_hash(self):
        status, report = self.evaluate(self.operations(), changed=True)
        self.assertEqual(status, 1, report)
        self.assertFalse(report["lgp_unchanged"], report)

    def test_rejects_absent_reordered_or_extra_operations(self):
        create, read, cancel = self.operations()
        for calls in ([read, cancel], [create, cancel], [create, read], [create, cancel, read],
                      [create, create, read, cancel]):
            with self.subTest(count=len(calls)):
                self.assert_rejects_observation(calls)
        status, report = self.evaluate([create, read, cancel], before_prepare=[create])
        self.assertEqual(status, 1, report)
        self.assertTrue(any(failure.startswith("observation:") for failure in report["failures"]), report)

    def test_rejects_unsafe_arguments(self):
        for patch in (
            {"auth": {"password_ref": {"env": "LOGINOM_DW_SECRET_TEST_FIXTURE"}}},
            {"settings": {"connection_string": "warehouse.example.com:/data/warehouse_smoke.fdb"}},
        ):
            with self.subTest(patch=patch):
                calls = self.operations()
                calls[0]["part"]["state"]["input"].update(patch)
                status, report = self.evaluate(calls)
                self.assertEqual(status, 1, report)
                self.assertTrue(any(failure.startswith("in-memory:") for failure in report["failures"]), report)

    def test_requires_matching_card_properties_dialog_and_cancel(self):
        for index, patch in (
            (1, {"connection_id": "2a8cec01-925e-428a-beac-f0c896c473ed"}),
            (1, {"properties": []}),
            (1, {"connection_dialog_state": {"initial_mode": "local"}}),
            (2, {"stayed_open": False}),
        ):
            with self.subTest(index=index, patch=patch):
                calls = self.operations()
                state = calls[index]["part"]["state"]
                receipt = json.loads(state["output"])
                receipt["output"].update(patch)
                state["output"] = json.dumps(receipt)
                self.assert_rejects_observation(calls)

    def test_rejects_cancel_that_applies_the_trial_comment(self):
        calls = self.operations()
        state = calls[-1]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["settings"]["comment"] = "discard-smoke"
        state["output"] = json.dumps(receipt)
        self.assert_rejects_observation(calls)

    def assert_rejects_observation(self, calls):
        status, report = self.evaluate(calls)
        self.assertEqual(status, 1, report)
        self.assertTrue(any(failure.startswith("observation:") for failure in report["failures"]), report)

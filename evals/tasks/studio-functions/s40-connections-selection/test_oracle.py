import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import CARD_ID, PACKAGE
from oracle_test_support import ReadOnlyCases, event, operation, receipt, replace_receipt


class ConnectionsSelectionTest(ReadOnlyCases, unittest.TestCase):
    case = Path(__file__).parent.resolve()
    package = PACKAGE
    answer = {"connection_id": CARD_ID, "menu_kind": "single", "test_available": True, "active": False}

    def reads(self):
        return [operation(
            "dock_connection_selection", "connection.selection",
            args={"action": "select_and_inspect_menus", "mode": "single", "label": "Контрольная SQLite"},
            output={"action": "select_and_inspect_menus", "selected_connection_ids": ["{" + CARD_ID.upper() + "}"],
                    "buttons": {"configure": True, "access_modifier": True, "clone": True, "test": True,
                                "activate": True, "delete": True},
                    "activate_pressed": False, "menu_kind": "single", "view_mode": "table",
                    "menu": [{"command": "mniTestConnection", "enabled": True}],
                    "inspector_inputs_toggled": False, "inspector_inputs": None},
        )]

    def test_profile_reads_allowed(self):
        extra = [
            event("dock_connection_ui", {"action": "inspect_scenario_connections"}, {}),
            event("dock_connection_card", {"action": "read_sqlite"}, {}),
            event("dock_connection_manage", {"action": "list"}, {}),
            operation("dock_connection_selection", "connection.selection", operation_id="preview",
                      args={"action": "preview_delete_prompt", "method": "delete_key", "connection_id": CARD_ID},
                      output={"action": "preview_delete_prompt", "confirmed": False, "deleted": False,
                              "inventory_preserved": True}),
        ]
        report = self.verdict(extra=extra)
        self.assertEqual(report["verdict"], "PASS", report["failures"])

    def test_repair_test_and_activate_are_rejected(self):
        for tool, action in (("dock_connection_ui", "repair_reference"),
                             ("dock_connection_card", "test_sqlite"),
                             ("dock_connection_card", "set_active")):
            with self.subTest(action=action):
                self.assert_failed_check(self.verdict(extra=[event(tool, {"action": action}, {})]), "read-only")

    def test_wrong_card_selection_rejected(self):
        reads = self.reads()
        data = receipt(reads[0])
        data["output"]["selected_connection_ids"] = ["other-card"]
        replace_receipt(reads[0], data)
        self.assert_failed_check(self.verdict(reads=reads), "observation")

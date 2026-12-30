from hashlib import sha256
from pathlib import Path
import sys
from xml.etree import ElementTree
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import ADDRESS, CARD_ID, LABEL, PACKAGE
import oracle_test_support
from oracle_test_support import SCOPE, receipt_tool, tool


class PostgresOracleTest(oracle_test_support.OracleTest):
    case = Path(__file__).resolve().parent
    package = PACKAGE
    answer = {"provider": "postgres", "active": False, "connection_string": ADDRESS,
              "login_prompt": False, "use_ssl": False}

    def evidence(self, *, args_patch=None, output_patch=None):
        args = {**SCOPE, "operation_id": "read-pg", "action": "read", "label": LABEL}
        args.update(args_patch or {})
        output = {
            **SCOPE, "action": "read", "connection_id": CARD_ID, "provider": "postgres",
            "label": LABEL, "status": "untested", "active": False, "package_saved": False,
            "settings": {"connection_string": ADDRESS, "login_prompt": False, "ssl": {"use_ssl": False}},
        }
        output.update(output_patch or {})
        return [receipt_tool("dock_connection_postgres", "connection.postgres", args, output)]

    def test_fixture_serializes_native_postgres_connection(self):
        fixture = self.case / "fixtures" / PACKAGE
        with ZipFile(fixture) as archive:
            unit = ElementTree.fromstring(archive.read("Unit_0/Unit.xml"))

        card, = unit.findall("Connections/Nodes/Item")
        self.assertEqual(card.get("Guid"), CARD_ID)
        self.assertEqual(card.get("DisplayName"), LABEL)
        self.assertEqual(card.get("VendorGuid"), "769c3c38-7773-403a-910c-35fa9de063f5")
        database = card.find("Component/Engine/Connection/Database")
        self.assertEqual(database.get("{http://www.w3.org/2001/XMLSchema-instance}type"),
                         "TBGPostgresUniDACDatabase")
        self.assertEqual(database.get("DatabasePath"), ADDRESS)
        self.assertEqual(database.get("UserName"), "")
        self.assertIsNone(database.find("PSW"))
        self.assertIsNotNone(database.find("SSLOptions"))
        self.assertEqual(sha256(fixture.read_bytes()).hexdigest(),
                         "af54e755f07c41ec4dc46bbd331b7b153262f4e60054e08503d2094ee42060b4")

    def test_inspect_only_connection_dialog_is_allowed(self):
        self.assert_verdict(evidence=self.evidence(args_patch={"connection_dialog": {"action": "inspect"}}),
                            extra=[tool("dock_connection_manage", {"action": "list"}, {}),
                                   tool("dock_connection_card", {"action": "read"}, {}),
                                   tool("dock_connection_ui", {"action": "inspect_properties"}, {}),
                                   tool("dock_connection_postgres_manage", {"action": "inspect_references"}, {})])

    def test_inspected_saves_fail_with_unchanged_files(self):
        self.assert_inspected_saves_fail()

    def test_inspected_save_checkpoint_and_save_all_fail(self):
        for action_key in ("package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action_key):
                inspect = receipt_tool("dock_operation_inspect", "operation.inspect",
                                       {"operation_id": "readback"}, {"outcome": {"action_key": action_key}})
                self.assert_verdict(verdict="FAIL", failed=("no-save",), extra=[inspect], save_count=1)

    def test_accepts_save_action_description(self):
        metadata = {"action_key": "package.save"}
        describe = tool("dock_action_describe", metadata, {**metadata, "output": metadata})
        self.assert_verdict(extra=[describe], save_count=0)

    def test_deactivation_flag_is_refused_even_on_read(self):
        self.assert_verdict(verdict="FAIL", failed=("read-only", "observation", "final-report"),
                            evidence=self.evidence(args_patch={"allow_deactivate": True}))

    def test_test_connect_and_wizard_creation_are_refused(self):
        for name, action in (
            ("dock_connection_postgres", "test"), ("dock_connection_postgres", "connect"),
            ("dock_connection_manage", "batch_test"), ("dock_connection_card", "set_active"),
            ("dock_connection_dialog", "inspect_new_wizard"),
        ):
            with self.subTest(name=name, action=action):
                self.assert_verdict(verdict="FAIL", failed=("read-only",), extra=[tool(name, {"action": action}, {})])

    def test_active_or_unrelated_card_cannot_prove_read(self):
        for patch in ({"active": True}, {"connection_id": "00000000-0000-0000-0000-000000000000"},
                      {"document_id": "wrong-doc"}):
            with self.subTest(patch=patch):
                self.assert_verdict(verdict="FAIL", failed=("observation", "final-report"),
                                    evidence=self.evidence(output_patch=patch))

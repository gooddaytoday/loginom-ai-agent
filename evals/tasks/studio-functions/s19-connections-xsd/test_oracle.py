"""Offline tests for the Studio smoke-eval oracle."""

import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


XSI_TYPE = "{http://www.w3.org/2001/XMLSchema-instance}type"
TASK_ID = "s19-connections-xsd"
PACKAGE = "xsd_smoke.lgp"
PACKAGE_GUID = "f9c4d48e-56c1-4d54-bc92-508de2b6fdb0"
INPUT_FILES = ("order.xsd", "line.xsd")
TOOL = "dock_connection_xsd"
ACTION = "connection.xsd"
CHECK = "xsd-read"
CARD = "b134371a-583b-43f5-b779-52326e7cef11"
ARGS = {"action": "read", "label": "Схемы тестовых заказов"}
EFFECT_POSSIBLE = False
FINAL_TEXT = "Подключение XSD не активно. Схемы по порядку: order.xsd, line.xsd."

def tool_event(tool, args, result):
    return {
        "type": "tool_use",
        "part": {
            "type": "tool",
            "tool": "loginom_" + tool,
            "state": {"status": "completed", "input": args, "output": json.dumps(result)},
        },
    }


class TestOracle(unittest.TestCase):
    def run_case(self, *, change=None, provider_error=False, save=False, changed_file=False,
                 wrong_scope=False, opened_path=None, missing_manifest=False, exit_code=0,
                 prohibited_action=False, extra=(), before_read=(), final_text=FINAL_TEXT, new_package=False):
        scope = {"document_id": "doc-sample", "workflow_id": "workflow-sample"}
        package_path = "/qa_designer/packages/" + PACKAGE
        prepared = tool_event("dock_prepare", {
            "intent": "open_package",
            "package_path": opened_path or package_path,
        }, {
            "prepared": True,
            "workspace": {
                "status": "READY",
                **scope,
                "workflow_ref": {"workflow_id": scope["workflow_id"]},
                "package_ref": {"path": opened_path or package_path},
            },
        })
        action_args = {"operation_id": "step-sample", **scope, **ARGS}
        output = {**scope, **self.action_output()}
        if wrong_scope:
            output["workflow_id"] = "another-workflow"
            action_args["workflow_id"] = "another-workflow"
        if change:
            change(output)
        action = tool_event(TOOL, action_args, {
            "status": "SUCCEEDED",
            "phase": "verified",
            "action_key": ACTION,
            "operation_id": action_args["operation_id"],
            "cleanup_complete": True,
            "effect_possible": EFFECT_POSSIBLE,
            "output": output,
        })
        events = [prepared, *before_read, action, *extra, {"type": "text", "part": {"text": final_text}}]
        if prohibited_action:
            events.insert(1, tool_event(TOOL, {**action_args, "action": "connect"}, {}))
        if save:
            events.append(tool_event("dock_action_run", {"action_key": "package.save_checkpoint"}, {}))
        if provider_error:
            events.append({"type": "error", "error": {"name": "APIError", "data": {"statusCode": 400}}})

        files = []
        storage = {}
        for name in (PACKAGE, *INPUT_FILES):
            source = Path(__file__).with_name("fixtures") / name
            directory = "packages" if name == PACKAGE else "inputs"
            studio_path = f"/qa_designer/{directory}/{name}"
            container_path = f"/workdir/UserStorage{studio_path}"
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            files.append({"studio_path": studio_path, "container_path": container_path, "sha256": digest})
            storage[container_path] = {"sha256": "0" * 64 if name == PACKAGE and changed_file else digest}

        if new_package:
            storage["/workdir/UserStorage/Common/new.lgp"] = {"sha256": "a" * 64}

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            events_path = root / "events.jsonl"
            seed_path = root / "seed.json"
            inspect_path = root / "inspect.json"
            events_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
            seed_path.write_text(json.dumps({"task_id": TASK_ID, "files": files}), encoding="utf-8")
            inspect_path.write_text(json.dumps({"storage_files": storage}), encoding="utf-8")
            return oracle.evaluate(
                events_path=events_path,
                stderr_path=None,
                archive_dir=None,
                stand_inspect_path=inspect_path,
                seed_manifest_path=None if missing_manifest else seed_path,
                exit_code=exit_code,
                secrets_file=None,
            )

    def assert_failed(self, *checks, **kwargs):
        result = self.run_case(**kwargs)
        self.assertEqual(result["verdict"], "FAIL", result)
        self.assertEqual([entry["id"] for entry in result["checks"] if not entry["passed"]], list(checks))

    def test_reads_expected_state(self):
        result = self.run_case()
        self.assertEqual(result["verdict"], "PASS", result)
        self.assertEqual(result["save_count"], 0)
        self.assertTrue(result["lgp_unchanged"])

    def test_final_report_allows_repeated_schema_paths(self):
        result = self.run_case(final_text=(
            "XSD is inactive: /qa_designer/inputs/order.xsd, /qa_designer/inputs/line.xsd. "
            "The main schema is order.xsd."
        ))
        self.assertEqual(result["verdict"], "PASS", result)

    def test_final_report_rejects_bad_schema_paths_and_conflicting_status(self):
        for text in (
            "XSD is inactive: /qa_designer/inputs/order.xsd.bak, /qa_designer/inputs/line.xsd.",
            "XSD is inactive: /qa_designer/inputs/order.xsd, /qa_designer/inputs/line.xsd.bak.",
            "XSD is inactive: order.xsd, line.xsd, /qa_designer/inputs/extra.xsd.bak.",
            "XSD is inactive: /qa_designer/inputs/order.xsd~, line.xsd.",
            "XSD is inactive: line.xsd, order.xsd, line.xsd.",
            "XSD: не выключено (неактивно). Схемы: order.xsd, line.xsd.",
            "XSD: not off (inactive). Schemas: order.xsd, line.xsd.",
            "XSD: неактивно: нет. Схемы: order.xsd, line.xsd.",
            "XSD: не активно, но включено. Схемы: order.xsd, line.xsd.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_allows_canvas_reads_and_rejects_unrelated_writes(self):
        canvas = tool_event("dock_canvas_ports_read", {}, {})
        result = self.run_case(extra=[canvas])
        self.assertEqual(result["verdict"], "PASS", result)
        for name in ("dock_ui_action", "dock_scenario_link", "dock_package_save_checkpoint"):
            with self.subTest(name=name):
                extra = [canvas, tool_event(name, {}, {"status": "REFUSED"})]
                result = self.run_case(extra=extra)
                self.assertIn("read-only", [check["id"] for check in result["checks"] if not check["passed"]])

    def test_rejects_receipt_from_another_workflow(self):
        self.assert_failed(CHECK, wrong_scope=True)

    def test_rejects_opening_same_name_in_another_directory(self):
        self.assert_failed(CHECK, "read-only", opened_path="/qa_designer/inputs/" + PACKAGE)

    def test_rejects_save_even_when_hash_matches(self):
        self.assert_failed("read-only", "no-save", save=True)

    def test_rejects_changed_lgp_without_save_receipt(self):
        self.assert_failed("no-save", changed_file=True)

    def test_requires_independent_manifest(self):
        self.assert_failed("no-save", missing_manifest=True)

    def test_rejects_http_400_with_successful_tool_receipt(self):
        self.assert_failed("provider-ok", provider_error=True)

    def test_rejects_nonzero_cli_exit(self):
        self.assert_failed("provider-ok", exit_code=1)

    def action_output(self):
        return {
            "action": "read",
            "provider": "xsd",
            "connection_id": CARD,
            "label": "Схемы тестовых заказов",
            "status": "untested",
            "active": False,
            "settings": {
                "title": "Схемы тестовых заказов",
                "files": ["/qa_designer/inputs/order.xsd", "/qa_designer/inputs/line.xsd"],
            },
            "package_saved": False,
        }

    def test_rejects_wrong_order_of_schemas(self):
        self.assert_failed(CHECK, change=lambda output: output["settings"]["files"].reverse())

    def test_rejects_active_card(self):
        self.assert_failed(CHECK, change=lambda output: output.update(active=True, status="on"))

    def test_rejects_wrong_card_with_same_label(self):
        self.assert_failed(CHECK, change=lambda output: output.update(connection_id="another-card"))

    def test_rejects_prohibited_operation_even_with_valid_readback(self):
        self.assert_failed("read-only", prohibited_action=True)

    def test_seed_has_loginom_742_package_structure(self):
        members = {
            "PackageIndex.xml", "PackageInfo.xml", "References.xml", "Reports.xml",
            "Variables.xml", "Unit_0/Info.xml", "Unit_0/Unit.xml",
        }
        with ZipFile(Path(__file__).with_name("fixtures") / PACKAGE) as archive:
            self.assertCountEqual(archive.namelist(), members)
            documents = {name: ET.fromstring(archive.read(name)) for name in members}
        for name, document in documents.items():
            with self.subTest(member=name):
                self.assertEqual(document.tag, Path(name).stem)

        info = documents["PackageInfo.xml"]
        self.assertEqual(info.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(info.get("Name"), Path(PACKAGE).stem)
        self.assertEqual(info.get("Guid"), PACKAGE_GUID)
        index = documents["PackageIndex.xml"]
        unit, = index.findall("Units/Item")
        self.assertEqual(unit.get("BasePath"), r"\Unit_0")
        self.assertCountEqual(
            [part.get("XMLFile") for part in index.iter() if "XMLFile" in part.attrib],
            ["\\" + name.replace("/", "\\") for name in members - {"PackageIndex.xml"}],
        )

    def fixture_unit(self):
        with ZipFile(Path(__file__).with_name("fixtures") / PACKAGE) as archive:
            return ET.fromstring(archive.read("Unit_0/Unit.xml"))

    def test_seed_places_xsd_card_only_in_connections(self):
        unit = self.fixture_unit()
        item = f'Item[@Guid="{CARD}"]'
        self.assertIsNotNone(unit.find(f"Connections/Nodes/{item}"), "XSD card missing from Connections/Nodes")
        self.assertIsNone(unit.find(f"WorkFlow/Nodes/{item}"), "XSD card present in WorkFlow/Nodes")

    def test_seed_contains_the_card_and_both_schema_files(self):
        card = self.fixture_unit().find(f'Connections/Nodes/Item[@Guid="{CARD}"]')
        self.assertIsNotNone(card)
        self.assertIsNone(card.find("Layout"))
        component = card.find("Component")
        engine = component.find("Engine")
        connection = engine.find("Connection")
        self.assertEqual(component.get(XSI_TYPE), "TBGModelConnectionComponent")
        self.assertEqual(engine.get(XSI_TYPE), "TBGModelConnectionComponentEngine")
        self.assertEqual(connection.get(XSI_TYPE), "TBGXSDFilesConnection")
        files = connection.find("XSDFiles")
        self.assertEqual(files.get("Count"), str(len(INPUT_FILES)))
        self.assertEqual([item.text for item in files.findall("I")], [
            f"/qa_designer/inputs/{name}" for name in INPUT_FILES
        ])
        for name in INPUT_FILES:
            schema = ET.parse(Path(__file__).with_name("fixtures") / name).getroot()
            self.assertEqual(schema.tag, "{http://www.w3.org/2001/XMLSchema}schema")

    def test_only_allows_list_on_generic_connection_manager(self):
        for action in ("list", "create", "edit", "update", "delete", "rename", "test", "activate", None):
            with self.subTest(action=action):
                event = tool_event("dock_connection_manage", {"action": action}, {"status": "SUCCEEDED"})
                if action == "list":
                    result = self.run_case(before_read=[event])
                    self.assertEqual(result["verdict"], "PASS", result)
                else:
                    self.assert_failed("read-only", before_read=[event])

    def test_rejects_unexpected_package_in_inspection(self):
        self.assert_failed("no-save", new_package=True)

    def test_final_report_matches_inactive_xsd_and_schema_order(self):
        result = self.run_case(final_text=(
            "The XSD connection is disabled. Saved paths: "
            "/qa_designer/inputs/order.xsd, then /qa_designer/inputs/line.xsd."
        ))
        self.assertEqual(result["verdict"], "PASS", result)
        for text in (
            "", "Задача не выполнена, результата нет",
            "XSD подключение активно: order.xsd, line.xsd.",
            "XSD подключение отключено: line.xsd, order.xsd.",
            "XSD is inactive: /other/order.xsd, line.xsd.",
            "XSD is inactive: order.xsd, line.xsd. The connection is active.",
            "REST подключение отключено: order.xsd, line.xsd.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

"""Exercise the oracle against CLI tool events and independent inspection evidence."""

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


DOCUMENT = "fixture-document"
ROOT = "root-workflow"
FIXTURE = Path(__file__).with_name("fixtures") / Path(oracle.PACKAGE).name

FINAL_TEXT = 'У оболочки «Проверка структуры» модификатор приватный. Внутренний узел «Внутренний расчёт» тоже приватный.'


def tool_event(tool, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {
        "type": "tool", "tool": "loginom_" + tool,
        "state": {"status": status, "input": args, "output": json.dumps(receipt)},
    }}


def open_package(path=oracle.PACKAGE):
    return tool_event("dock_prepare", {"intent": "open_package", "package_path": path}, {
        "prepared": True, "workspace": {
            "status": "READY", "document_id": DOCUMENT, "workflow_ref": {"workflow_id": ROOT},
            "package_ref": {"path": path},
        },
    })


def read_event(args, output, *, workflow=ROOT, receipt_overrides=None):
    scope = {"document_id": DOCUMENT, "workflow_id": workflow}
    return tool_event(oracle.TOOL, {"operation_id": "read-" + workflow, **scope, **args}, {
        "status": "SUCCEEDED", "phase": "verified", "action_key": oracle.ACTION,
        "operation_id": "read-" + workflow, "cleanup_complete": True, "effect_possible": False,
        "output": {**scope, "package_saved": False, **output},
        **(receipt_overrides or {}),
    })


class TestOracle(unittest.TestCase):
    def evaluate(self, events=None, *, save=None, save_counter=None, changed_file=False,
                 wrong_manifest=False, exit_code=0, upload=False, new_package=False, final_text=FINAL_TEXT):
        events = list(self.valid_events() if events is None else events)
        if upload:
            events[0]["part"]["state"]["input"]["local_package_path"] = "uploaded.lgp"
        events.append({"type": "text", "part": {"text": final_text}})
        if save is not None:
            events.append(tool_event("dock_action_run", {"action_key": save}, {}, status="error"))
        if save_counter is not None:
            events.append(tool_event("dock_operation_inspect", {}, {"output": {save_counter: 1}}))
        container_path = "/workdir/UserStorage" + oracle.PACKAGE
        digest = hashlib.sha256(FIXTURE.read_bytes()).hexdigest()
        manifest = {"task_id": "another-task" if wrong_manifest else oracle.TASK_ID, "files": [{
            "studio_path": oracle.PACKAGE, "container_path": container_path, "sha256": digest,
        }]}
        inspected = {"storage_files": {container_path: {"sha256": "0" * 64 if changed_file else digest}}}

        if new_package:
            inspected["storage_files"]["/workdir/UserStorage/Common/new.lgp"] = {"sha256": digest}

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            events_path = root / "events.jsonl"
            seed_path = root / "seed.json"
            inspect_path = root / "inspect.json"
            events_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
            seed_path.write_text(json.dumps(manifest), encoding="utf-8")
            inspect_path.write_text(json.dumps(inspected), encoding="utf-8")
            return oracle.evaluate(
                events_path=events_path, stderr_path=None, archive_dir=None,
                stand_inspect_path=inspect_path, seed_manifest_path=seed_path,
                exit_code=exit_code, secrets_file=None,
            )

    def assert_failed(self, *checks, **kwargs):
        verdict = self.evaluate(**kwargs)
        self.assertEqual(verdict["verdict"], "FAIL", verdict)
        self.assertEqual([entry["id"] for entry in verdict["checks"] if not entry["passed"]], list(checks))

    def test_reads_expected_state_without_saving(self):
        verdict = self.evaluate()
        self.assertEqual(verdict["verdict"], "PASS", verdict)
        self.assertEqual(verdict["save_count"], 0)
        self.assertTrue(verdict["lgp_unchanged"])

    def test_rejects_unrelated_mutations_with_unchanged_hash(self):
        for tool, args in (
            ("dock_ui_action", {"action": {"verb": "drag"}}),
            ("dock_scenario_link", {}),
            ("dock_action_run", {"action_key": "scenario.link"}),
        ):
            with self.subTest(tool=tool):
                event = tool_event(tool, args, {"status": "SUCCEEDED", "phase": "verified"})
                self.assert_failed(oracle.CHECK, events=[*self.valid_events(), event])

    def test_rejects_save_and_save_as_attempts_with_unchanged_hash(self):
        for action in ("package.save", "package.save_as", "package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action):
                self.assert_failed(oracle.CHECK, "no-save", save=action)

    def test_rejects_nonzero_save_or_save_as_counter(self):
        for counter in ("save", "save_as"):
            with self.subTest(counter=counter):
                self.assert_failed("no-save", save_counter=counter)

    def test_accepts_save_description_but_rejects_inspected_save(self):
        metadata = {"action_key": "package.save"}
        describe = tool_event("dock_action_describe", metadata, {"output": metadata})
        events = [*self.valid_events(), describe]
        result = self.evaluate(events=events)
        self.assertEqual(result["verdict"], "PASS", result)
        inspect = tool_event("dock_operation_inspect", {}, {"output": {"outcome": {"action_key": "package.save_as"}}})
        self.assert_failed("no-save", events=[*events, inspect])

    def test_rejects_changed_lgp_without_save_receipt(self):
        self.assert_failed("no-save", changed_file=True)

    def test_rejects_wrong_seed_manifest(self):
        self.assert_failed("no-save", wrong_manifest=True)

    def test_rejects_nonzero_cli_exit(self):
        self.assert_failed("provider-ok", exit_code=1)

    def test_rejects_provider_error_despite_confirmed_readback(self):
        error = {"type": "error", "error": {"name": "APIError", "data": {"statusCode": 400}}}
        self.assert_failed("provider-ok", events=[*self.valid_events(), error])

    def test_rejects_read_from_a_different_package(self):
        events = self.valid_events()
        events[0] = open_package("/qa_designer/inputs/" + FIXTURE.name)
        self.assert_failed(oracle.CHECK, events=events)

    def test_fixture_is_loginom_742_package(self):
        with ZipFile(FIXTURE) as archive:
            package = ET.fromstring(archive.read("PackageInfo.xml"))
            index = ET.fromstring(archive.read("PackageIndex.xml"))
            indexed = {
                entry.attrib["XMLFile"].lstrip("\\").replace("\\", "/")
                for entry in index.iter() if "XMLFile" in entry.attrib
            }
            self.assertEqual(indexed, set(archive.namelist()) - {"PackageIndex.xml"})
            for name in indexed:
                self.assertEqual(ET.fromstring(archive.read(name)).tag, Path(name).stem)
        self.assertEqual(package.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(package.get("Name"), FIXTURE.stem)

    def navigation(self, direction, source, destination, *, target=oracle.SUBMODEL, new_tab=False):
        navigation = {"direction": direction}
        if direction == "enter":
            navigation["node_ref"] = {"document_id": DOCUMENT, "workflow_id": source, "node_id": target}
            if new_tab:
                navigation["open_in_new_tab"] = True
        return tool_event("dock_prepare", {
            "intent": "existing_workflow", "workflow_ref": {"workflow_id": source}, "graph_navigation": navigation,
        }, {"prepared": True, "workspace": {
            "status": "READY", "phase": "graph_navigation", "effect_possible": True, "document_id": DOCUMENT,
            "workflow_ref": {"workflow_id": destination}, "package_ref": {"path": oracle.PACKAGE},
        }})

    def access_read(self, node, workflow, *, canvas=False, modifier="private"):
        access = {"node_id": node, "guid": "{" + node.upper() + "}", "supports_visibility": True,
                  "modifier": modifier}
        return read_event(
            {"kind": "read", **({} if canvas else {"node_id": node})},
            {"kind": "read", **({"nodes": [access]} if canvas else access)},
            workflow=workflow,
        )

    def valid_events(self):
        return [
            open_package(), self.access_read(oracle.SUBMODEL, ROOT),
            self.navigation("enter", ROOT, "nested"), self.access_read(oracle.INNER_NODE, "nested"),
            self.navigation("leave", "nested", "returned-root"),
        ]

    def test_accepts_canvas_read_and_enter_in_new_tab(self):
        events = [
            open_package(), self.navigation("enter", ROOT, "nested", new_tab=True),
            self.access_read(oracle.INNER_NODE, "nested", canvas=True),
            self.navigation("leave", "nested", "returned-root"),
            self.access_read(oracle.SUBMODEL, "returned-root", canvas=True),
        ]
        self.assertEqual(self.evaluate(events)["verdict"], "PASS")

    def test_accepts_auxiliary_read_only_calls(self):
        extra = [
            tool_event("dock_workspace_observe", {"scope": "graph"}, {}),
            tool_event("dock_operation_inspect", {"operation_id": "read-root"}, {}),
            tool_event("dock_scenario_execution", {"mode": "read_error"}, {}),
            tool_event("dock_derived_component", {"change": {"kind": "list"}}, {}),
            tool_event(oracle.TOOL, {"kind": "list_targets", "wizard": "execute"}, {}),
            tool_event(oracle.TOOL, {"kind": "list_targets", "wizard": "reference"}, {}),
        ]
        self.assertEqual(self.evaluate([*self.valid_events(), *extra])["verdict"], "PASS")

    def test_rejects_all_structure_and_access_mutations(self):
        commands = [
            *(("dock_submodel_structure", {"mode": mode}) for mode in ("collapse", "expand", "configure_port")),
            *((oracle.TOOL, {"kind": kind}) for kind in ("visibility", "execute", "reference")),
        ]
        for tool, args in commands:
            with self.subTest(tool=tool, args=args):
                event = tool_event(tool, args, {"status": "NOT_APPLIED"})
                self.assert_failed(oracle.CHECK, events=[*self.valid_events(), event])

    def test_rejects_scenario_execution_and_derived_node_placement(self):
        for tool, args in (
            ("dock_scenario_execution", {"mode": "activate_node"}),
            ("dock_scenario_execution", {"mode": "deactivate_subnodes"}),
            ("dock_scenario_execution", {"mode": "cancel_process"}),
            ("dock_derived_component", {"change": {"kind": "instantiate"}}),
        ):
            with self.subTest(tool=tool, args=args):
                event = tool_event(tool, args, {"status": "NOT_APPLIED"})
                self.assert_failed(oracle.CHECK, events=[*self.valid_events(), event])

    def test_requires_entering_the_fixture_submodel(self):
        events = self.valid_events()
        events[2] = self.navigation("enter", ROOT, "nested", target=oracle.INNER_NODE)
        self.assert_failed(oracle.CHECK, events=events)

    def test_requires_a_verified_return_to_parent(self):
        self.assert_failed(oracle.CHECK, events=self.valid_events()[:-1])

    def test_rejects_inner_read_in_the_wrong_workflow(self):
        events = self.valid_events()
        events[3] = self.access_read(oracle.INNER_NODE, ROOT)
        self.assert_failed(oracle.CHECK, events=events)

    def test_rejects_wrong_modifier(self):
        events = self.valid_events()
        events[3] = self.access_read(oracle.INNER_NODE, "nested", modifier="published")
        self.assert_failed(oracle.CHECK, events=events)

    def test_fixture_contains_existing_submodel_and_inner_calculator(self):
        with ZipFile(FIXTURE) as archive:
            unit = ET.fromstring(archive.read("Unit_0/Unit.xml"))
        model, = unit.findall("WorkFlow/Nodes/Item")
        engine = model.find("Component/Engine")
        model_unit = engine.find("ModelUnit")
        child, = model_unit.findall("WorkFlow/Nodes/Item")
        xsi_type = "{http://www.w3.org/2001/XMLSchema-instance}type"
        self.assertEqual(model.get("VendorGuid"), "a38d1b44-ce57-4f4c-9357-2adb8697d6f3")
        self.assertEqual(engine.get(xsi_type), "TBGModelGenericComponentEngine")
        self.assertEqual(child.find("Component/Engine").get(xsi_type), "TBGCalcVariables")
        self.assertEqual((model.get("Guid"), model.get("DisplayName")), (oracle.SUBMODEL, "Проверка структуры"))
        self.assertEqual((child.get("Guid"), child.get("DisplayName")), (oracle.INNER_NODE, "Внутренний расчёт"))
        for node in (model, child):
            self.assertEqual(node.get("Visibility", "mvPrivate"), "mvPrivate")
        self.assertCountEqual(
            [(node.get("Name"), node.find("Component").get(xsi_type))
             for node in model_unit.findall("WorkFlow/ServiceNodes/Item")],
            [("VariablesNode", None), ("InputNode", "TBGModelInputComponent"),
             ("OutputNode", "TBGModelOutputComponent")],
        )
        self.assertIsNotNone(model_unit.find("ModelViews"))
        self.assertIsNotNone(model.find("Position"))
        self.assertIsNotNone(child.find("Position"))

    def test_rejects_upload_and_new_package_independently(self):
        for check, changes in ((oracle.CHECK, {"upload": True}), ("no-save", {"new_package": True})):
            with self.subTest(changes=changes):
                self.assert_failed(check, **changes)

    def test_final_report_matches_verified_receipt(self):
        report = self.evaluate(final_text='Structure Check submodel: private. Its Internal Calculation node has private access.')
        self.assertEqual(report["verdict"], "PASS", report)
        for text in (
            "", "Задача не выполнена, результата нет",
            'Подмодель «Проверка структуры» публичная, «Внутренний расчёт» приватный.',
            'Подмодель «Проверка структуры» приватная, «Внутренний расчёт» защищённый.',
            'Подмодель «Проверка структуры» приватная, узел «Другой расчёт» приватный.',
            'Structure Check: private. Internal Calculation is not private.',
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_requires_private_access_for_each_node(self):
        for text in (
            "Подмодель «Проверка структуры» приватная и содержит узел «Внутренний расчёт».",
            "Подмодель «Проверка структуры» имеет приватный доступ и содержит узел «Внутренний расчёт».",
            "Structure Check is private and contains Internal Calculation.",
            "Structure Check is private and contains Internal Calculation (internal).",
            "Подмодель «Проверка структуры» приватная и содержит узел «Внутренний расчёт» (модификатор: внутренний).",
            "Подмодель «Проверка структуры» приватная. Узел «Внутренний расчёт» (внутренний).",
            "Submodel Structure Check (private). Node Internal Calculation access: internal.",
            "Structure Check is private with private access and contains Internal Calculation.",
            "Structure Check (private) contains Internal Calculation (private and internal).",
            "Structure Check (private). Internal Calculation (private). Internal Calculation access: internal.",
            "Подмодель «Проверка структуры» приватная. Узел «Внутренний расчёт» — внутренний, приватный.",
            "Submodel Structure Check (private). Node Internal Calculation (internal and private).",
            "Submodel Structure Check (private). Node Internal Calculation (private and internal).",
            "Submodel Structure Check (private). Node Internal Calculation (private, internal).",
            "Submodel Structure Check (private). Node Internal Calculation (internal, private).",
            "Structure Check (private). Internal Calculation is private and internal.",
            "Подмодель «Проверка структуры» приватная. Узел «Внутренний расчёт» приватный и внутренний.",
            "Internal Calculation: private and internal.",
            "Подмодель «Проверка структуры» — приватная. Узел «Внутренний расчёт» — внутренний приватный.",
            "Structure Check (private). Internal Calculation is private, internal.",
            "Structure Check (private). Internal Calculation is internal, private.",
            "Structure Check (private). Internal Calculation is private/internal.",
            "Structure Check (private). Internal Calculation is internal or private.",
            "Structure Check (private). Internal Calculation: **private**, **internal**.",
            "Structure Check (private). Internal Calculation (access: private; access: internal).",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_accepts_independent_and_shared_access_statements(self):
        for text in (
            "Внутри подмодели «Проверка структуры» (приватная) находится приватный узел «Внутренний расчёт».",
            "Submodel Structure Check (private) contains Internal Calculation (private).",
            "Подмодель «Проверка структуры» и «Внутренний расчёт» приватные.",
            "Both Structure Check and Internal Calculation are private.",
            "Structure Check: `private`\nInternal Calculation: **private**.",
            "Подмодель «Проверка структуры» и узел «Внутренний расчёт» имеют приватный модификатор доступа.",
            "Подмодель «Проверка структуры» и узел «Внутренний расчёт» приватные.",
            "Подмодель «Проверка структуры» и её внутренний узел «Внутренний расчёт» — приватные.",
            "Structure Check and the node Internal Calculation are private.",
            "Structure Check and the Internal Calculation node are private.",
            "Подмодель «Проверка структуры» приватная. Её внутренний узел — «Внутренний расчёт» — тоже приватный.",
            "Подмодель «Проверка структуры» (приватная). Внутри неё (во внутреннем сценарии) находится узел «Внутренний расчёт» (приватный).",
            "Подмодель «Проверка структуры» — приватная. Внутренний сценарий содержит приватный узел «Внутренний расчёт».",
            "Submodel Structure Check (private). Internal scenario contains private node Internal Calculation.",
            "Подмодель «Проверка структуры» приватная. Внутренние свойства узла «Внутренний расчёт»: private.",
            "Подмодель «Проверка структуры» — приватная. Внутренний приватный узел «Внутренний расчёт» — приватный.",
        ):
            with self.subTest(text=text):
                result = self.evaluate(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

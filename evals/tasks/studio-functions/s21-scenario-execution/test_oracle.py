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
TASK_ID = "s21-scenario-execution"
PACKAGE = "execution_smoke.lgp"
PACKAGE_GUID = "137b1e36-98bf-411e-ba84-4b3b0510760c"
INPUT_FILES = ()
TOOL = "dock_scenario_execution"
ACTION = "scenario.execution"
CHECK = "execution-status"
NODE = "ccbf5c30-bff5-4448-9366-08473a6bae9e"
ARGS = {"mode": "activate_node", "node_id": NODE}
EFFECT_POSSIBLE = True

FINAL_TEXT = 'Узел «Локальный расчёт» успешно завершил выполнение. Серверный статус — 4.'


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
                 prohibited_action=False, extra=(), final_text=FINAL_TEXT):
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
        events = [prepared, action, *extra, {"type": "text", "part": {"text": final_text}}]
        if prohibited_action:
            events.insert(1, tool_event(TOOL, {**action_args, "mode": "activate_all"}, {}))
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
            "mode": "activate_node",
            "node_id": NODE,
            "result": "completed",
            "nodes": [{"node_id": NODE, "status": 4}],
        }

    def test_rejects_running_or_failed_result(self):
        for result, status in (("running", 2), ("failed", 3), ("unchanged", 4)):
            with self.subTest(result=result):
                self.assert_failed(CHECK, change=lambda output: output.update(
                    result=result, nodes=[{"node_id": NODE, "status": status}],
                ))

    def test_rejects_active_status_from_another_node(self):
        self.assert_failed(CHECK, change=lambda output: output.update(
            nodes=[{"node_id": "another-node", "status": 4}],
        ))

    def test_rejects_terminal_receipt_with_inactive_node(self):
        self.assert_failed(CHECK, change=lambda output: output["nodes"][0].update(status=2))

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

    def test_seed_contains_an_isolated_local_calculation(self):
        workflow = self.fixture_unit().find("WorkFlow")
        node, = workflow.findall("Nodes/Item")
        self.assertEqual(node.get("Guid"), NODE)
        self.assertIsNone(node.find("Layout"))
        self.assertIsNotNone(node.find("Position"))
        component = node.find("Component")
        variables_socket = component.find('InputSockets/Item[@Name="Variables"]/Socket')
        self.assertEqual(variables_socket.get(XSI_TYPE), "TBGTuneVariablesSocket")
        self.assertEqual(variables_socket.get("Virgin"), "true")
        engine = component.find("Engine")
        self.assertEqual(engine.get(XSI_TYPE), "TBGCalcVariables")
        expression, = engine.findall("Expressions/Item")
        self.assertEqual(expression.get("Name"), "SmokeValue")
        self.assertEqual(expression.get("DataType"), "dtFloat")
        self.assertEqual(expression.get("Expression"), "7")
        self.assertEqual(workflow.findall("Links/Item"), [])
        self.assertEqual(workflow.findall("ServiceLinks/Item"), [])

    def test_final_report_matches_verified_receipt(self):
        result = self.run_case(final_text='Local calculation completed successfully (status on the server: 4).')
        self.assertEqual(result["verdict"], "PASS", result)
        for text in (
            "", "Задача не выполнена, результата нет",
            'Узел «Локальный расчёт» выполнен. Серверный статус — 3.',
            'Узел «Локальный расчёт» не завершён. Серверный статус — 4.',
            'Узел «Другой расчёт» выполнен. Серверный статус — 4.',
            'Local calculation completed. Status: 4. Server status: 3.',
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_accepts_completed_status_wording(self):
        for text in (
            "Локальный расчёт завершён. Серверный статус равен 4.",
            "Local calculation completed. Server status is 4.",
            "Локальный расчёт завершён. Код статуса 4.",
            "Local calculation completed. Status equals 4 (active).",
            "Локальный расчёт завершён без сбоев. Серверный статус — 4.",
            "Локальный расчёт завершён без ошибок. Серверный статус - 4.",
            "Локальный расчёт завершён. Серверный статус — 4. Ошибок: 0.",
            "Local calculation completed without errors. Server status is 4.",
            "Local calculation completed. Server status is 4. No errors.",
            "Local calculation completed. Server status is 4. Errors: 0.",
            "Локальный расчёт выполнен без ошибок и сбоев. Серверный статус — 4.",
            "Локальный расчёт завершён. Серверный статус — 4. Ошибок нет.",
            "Локальный расчёт завершён. Серверный статус — 4. Сбоев нет.",
            "Локальный расчёт завершён. Серверный статус — 4. 0 ошибок.",
            "Локальный расчёт завершён. Серверный статус — 4. Ошибки отсутствуют.",
            "Локальный расчёт завершён. Серверный статус — 4 (активен). Ошибок не было.",
            "Local calculation completed. Server status is 4. 0 errors.",
            "Local calculation completed. Server status is 4. Errors = 0.",
            "Local calculation completed. Server status is 4. Errors: none.",
            "Local calculation completed. Server status is 4. Errors: no.",
            "Local calculation completed. Server status is 4. Errors: false.",
            "Local calculation completed. Server status is 4. No error.",
            "Local calculation completed. Server status is 4. Error count: 0.",
            "Local calculation completed. Server status is 4. Error: 0.",
            "Local calculation completed without failures or errors. Server status is 4.",
            "Local calculation completed. Server status is 4. Zero errors.",
            "Локальный расчёт завершён. Серверный статус — 4. Ошибки не обнаружены.",
        ):
            with self.subTest(text=text):
                result = self.run_case(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

    def test_final_report_rejects_failure_or_inactive_status(self):
        for text in (
            "Локальный расчёт завершился сбоем, статус 4.",
            "Локальный расчёт выполнен. Серверный статус — 4 (неактивен)",
            "Local calculation completed. Server status is -4.",
            "Local calculation completed. Status: 4. Server status is -4.",
            "Локальный расчёт выполнен. Серверный статус — 4 (узел неактивен).",
            "Локальный расчёт выполнен. Серверный статус — 4, но неактивен.",
            'Локальный расчёт выполнен. Серверный статус — 4 ("неактивен").',
            "Код статуса 4 (ошибка)",
            "Локальный расчёт выполнен. Код статуса 4 (ошибка).",
            "Local calculation completed. Server status is 4 (node is not active).",
            "Local calculation completed. Server status is 4. No errors on the server, but the client failed.",
            "No errors on the server, but the client failed.",
            "Ошибок нет, но расчёт завершился сбоем.",
            "Local calculation completed. Server status is 4. Ошибок нет, но расчёт завершился сбоем.",
            "Local calculation completed. Server status is 4. Errors = 1.",
            "Local calculation completed with errors — no output was generated. Server status is 4.",
            "Local calculation completed. Server status is 4. Errors — no output was generated.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

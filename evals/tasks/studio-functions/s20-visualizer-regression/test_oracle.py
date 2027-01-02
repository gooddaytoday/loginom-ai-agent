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
TASK_ID = "s20-visualizer-regression"
PACKAGE = "regression_smoke.lgp"
PACKAGE_GUID = "fcca4dc4-6861-4b9b-a916-4fdbe9dfc7c7"
INPUT_FILES = ()
TOOL = "dock_visualizer_regression"
ACTION = "visualizer.regression"
CHECK = "regression-read"
NODE = "5a3f77e2-144b-4b62-ae3c-f1b4208bfee1"
VIEW = "25adced1-9c2c-45ee-a42c-b003f689938c"
ARGS = {"action": "read", "node_id": NODE, "allow_untrained": True}
EFFECT_POSSIBLE = False

FINAL_TEXT = 'Для необученной линейной модели открыт отчёт по регрессии. Доступно 7 критериев.'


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
            events.insert(1, tool_event("dock_scenario_execution", {**scope, "mode": "activate_node", "node_id": NODE}, {}))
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
            "action": "read",
            "node_id": NODE,
            "view_guid": VIEW,
            "port_guid": "e98be5ba-c627-3a55-af82-a399dd13c73b",
            "created": False,
            "trained": False,
            "returned_to_scenario": True,
            "package_saved": False,
            "save": 0,
            "save_as": 0,
            "wizard": 0,
            "report": {
                "kind": "linear",
                "criteria": [
                    {"name": name, "value": index}
                    for index, name in enumerate(("f_pvalue", "r2", "adj_r2", "aic", "aicc", "bic", "hqc"))
                ],
            },
        }

    def test_rejects_new_card(self):
        self.assert_failed(CHECK, change=lambda output: output.update(created=True))

    def test_rejects_same_kind_on_wrong_card(self):
        self.assert_failed(CHECK, change=lambda output: output.update(view_guid="another-card"))

    def test_rejects_wrong_model_kind_or_incomplete_criteria(self):
        with self.subTest("model kind"):
            self.assert_failed(CHECK, change=lambda output: output["report"].update(kind="logistic"))
        with self.subTest("criteria"):
            self.assert_failed(CHECK, change=lambda output: output["report"]["criteria"].pop())

    def test_rejects_missing_return_to_scenario(self):
        self.assert_failed(CHECK, change=lambda output: output.update(returned_to_scenario=False))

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

    def test_seed_links_the_existing_report_to_the_component_port(self):
        unit = self.fixture_unit()
        model = unit.find(f'WorkFlow/Nodes/Item[@Guid="{NODE}"]')
        self.assertIsNotNone(model)
        self.assertIsNone(model.find("Layout"))
        self.assertIsNotNone(model.find("Position"))
        engine = model.find("Component/Engine")
        self.assertEqual(engine.get(XSI_TYPE), "TBGLinRegressionEngine")
        self.assertIsNotNone(engine.find("Random[@RandSeed]"))
        self.assertIsNone(engine.find("RandomConfiguration"))
        self.assertIsNone(engine.find("TrainingResults"))
        component_port = model.find('ServiceOutputPorts/Item[@Name="ComponentOutputPort"]')
        self.assertEqual(component_port.get("Guid"), oracle.COMPONENT_PORT)
        view = unit.find(f'ModelViews/Nodes/Item[@Guid="{VIEW}"]')
        self.assertIsNotNone(view)
        self.assertEqual(view.get("VendorGuid"), "3f113f5e-420c-431f-ad16-43ee015f2af9")
        view_input, = view.findall("InputPorts/Item")
        input_socket = view.find(f'Component/InputSockets/Item[@Guid="{view_input.get("Guid")}"]/Socket')
        self.assertEqual(input_socket.get(XSI_TYPE), "TBGModelInputSocket")
        self.assertEqual(view.find("Component/Engine").get(XSI_TYPE), "TBGLinRegressReport")
        link, = unit.findall("ModelViews/Links/Item")
        self.assertEqual(link.find("SourcePort").attrib, {
            "NodeGuid": NODE, "PortGuid": component_port.get("Guid"),
        })
        self.assertEqual(link.find("TargetPort").attrib, {
            "NodeGuid": VIEW, "PortGuid": view_input.get("Guid"),
        })

    def test_final_report_matches_verified_receipt(self):
        result = self.run_case(final_text='The linear regression report is for an untrained model. Criteria: p-value (F), R², adjusted R², AIC, AICc, BIC, HQC.')
        self.assertEqual(result["verdict"], "PASS", result)
        for text in (
            "", "Задача не выполнена, результата нет",
            'Линейная регрессия: модель обучена, доступно 7 критериев.',
            'Линейная регрессия: модель необучена, доступно 8 критериев.',
            'Логистическая регрессия: модель не обучена, доступно 7 критериев.',
            'Linear regression report: model not trained. Criteria: R2, BIC.',
            'The linear regression report has 7 criteria. The model was untrained. The model is trained.',
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_distinguishes_criterion_count_from_list(self):
        prefix = "Отчёт линейной регрессии, модель не обучена. "
        for criteria in (
            "Критериев 7.",
            "7 доступных критериев.",
            "7 available criteria.",
            "7 из 7 доступных критериев.",
            "7 критериев: p-value (F), R2, adjusted R2, AIC, AICc, BIC, HQC.",
        ):
            with self.subTest(criteria=criteria):
                result = self.run_case(final_text=prefix + criteria)
                self.assertEqual(result["verdict"], "PASS", result)
        for criteria in (
            "7 критериев: RMSE, R2, adjusted R2, AIC, AICc, BIC, HQC.",
            "7 критериев: R2, BIC.",
            "0 of 7 criteria.",
        ):
            with self.subTest(criteria=criteria):
                self.assert_failed("final-report", final_text=prefix + criteria)

    def test_final_report_rejects_metrics_absent_from_receipt(self):
        prefix = "Linear regression report. The model is untrained. "
        for criteria in (
            "7 available criteria (RMSE, MAE, MSE, MAPE, SMAPE, MSLE, MedAE).",
            "7 criteria: p-value (F), R2, adjusted R2, AIC, AICc, BIC, HQC, RMSE.",
            "Критерии (7): RMSE, foo.",
            "7 критериев — RMSE, MSE, MAE, MAPE, WAPE, SMAPE, MASE.",
            "7 criteria – WAPE.",
            "7 criteria - MedAE.",
            *(f"7 criteria ({metric})." for metric in ("MAE", "MSE", "MAPE", "SMAPE", "MSLE", "MASE")),
        ):
            with self.subTest(criteria=criteria):
                self.assert_failed("final-report", final_text=prefix + criteria)

    def test_final_report_allows_training_noun_and_numbered_criteria_list(self):
        for text in (
            "Тип отчёта: линейная регрессия (linear).\n"
            "Состояние обучения: модель не обучена (trained: false).\n"
            "Доступные критерии:\n1. f_pvalue\n2. r2\n3. adj_r2\n4. aic\n5. aicc\n6. bic\n7. hqc",
            "Линейная регрессия. Обучение не проводилось (модель не обучена). "
            "Доступные критерии: 1. f_pvalue, 2. r2, 3. adj_r2, 4. aic, 5. aicc, 6. bic, 7. hqc.",
            "Линейная регрессия. Состояние обучения: модель не обучена. "
            "Доступные критерии: 1) f_pvalue, 2) r2, 3) adj_r2, 4) aic, 5) aicc, 6) bic, 7) hqc.",
            "Линейная регрессия. Состояние обучения: модель не обучена (trained: false).\n"
            "Доступные критерии (7):\n1. f_pvalue\n2. r2\n3. adj_r2\n4. aic\n5. aicc\n6. bic\n7. hqc",
        ):
            with self.subTest(text=text):
                result = self.run_case(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

    def test_final_report_rejects_trained_claims_missing_hqc_and_wrong_counts(self):
        for text in (
            "Тип отчёта: линейная регрессия. Состояние обучения: модель обучена (trained: true). "
            "Доступные критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Состояние обучения: модель не обучена, trained: true. Доступно 7 критериев.",
            "Линейная регрессия. Состояние обучения: модель не обучена, модель обучена. Доступно 7 критериев.",
            "Тип отчёта: линейная регрессия.\nСостояние обучения: модель не обучена.\n"
            "Доступные критерии:\n1. f_pvalue\n2. r2\n3. adj_r2\n4. aic\n5. aicc\n6. bic",
            "Линейная регрессия. Состояние обучения: модель не обучена.\n"
            "Доступные критерии (6):\n1. f_pvalue\n2. r2\n3. adj_r2\n4. aic\n5. aicc\n6. bic\n7. hqc",
            "Линейная регрессия. Состояние обучения: модель не обучена. Доступные критерии: 1.",
            "Линейная регрессия, модель не обучена. Критериев: 8. Возврат выполнен.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_parenthesized_criterion_count_and_paren_list(self):
        for text in (
            "Линейная регрессия, модель не обучена (критериев: 7).",
            "Linear regression, untrained (criteria: 7).",
            "Линейная регрессия. Состояние обучения: модель не обучена. "
            "Доступные критерии: 1) f_pvalue, 2) r2, 3) adj_r2, 4) aic, 5) aicc, 6) bic, 7) hqc.",
        ):
            with self.subTest(text=text):
                result = self.run_case(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)
        for text in (
            "Линейная регрессия, модель не обучена (критериев: 6): f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия, модель не обучена (критериев: 5). Доступно 7 критериев.",
            "Linear regression, untrained (criteria: 5). Criteria: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия, модель не обучена. 7 критериев. Доступные критерии: 1)",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_rejects_multiline_nbsp_and_parenthesized_wrong_counts(self):
        for text in (
            "Линейная регрессия. Модель не обучена. Количество критериев:\n6\nКритерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Доступно 6\u00A0критериев: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Доступно 6\nкритериев: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия, модель не обучена (критериев: 1) f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия, модель не обучена (модель не обучена, критериев: 1) f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Linear regression, untrained (criteria: 1) f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия, модель не обучена (критериев: 0) f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия, модель не обучена. Количество критериев: 1.\nf_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_final_report_rejects_training_completed_claims_and_allows_neutral_headers(self):
        for text in (
            "Линейная регрессия. Модель не обучена. Обучение модели завершено. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Обучение выполнено. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Обучение прошло успешно. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Модель обучена. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Состояние обучения: завершено. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Выполнено обучение модели. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Линейная регрессия. Модель не обучена. Модель прошла обучение. Критерии: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Linear regression. Model is untrained. Training completed. Criteria: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Linear regression. Model is untrained. Training finished. Criteria: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Linear regression. Model is untrained. Training succeeded. Criteria: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Linear regression. Model is untrained. Training status: completed. Criteria: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
            "Linear regression. Model is untrained. Model completed training. Criteria: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)
        for text in (
            "Тип отчёта: линейная регрессия (linear).\nСостояние обучения: модель не обучена (trained: false).\n"
            "Доступно 7\u00A0критериев: f_pvalue, r2, adj_r2, aic, aicc, bic, hqc.\nВозврат в сценарий выполнен.",
            "Линейная регрессия.\nСостояние обучения: модель не обучена (trained: false)\n"
            "Чтение отчёта выполнено\nОбучение не проводилось\nДоступно 7 критериев.",
            "Линейная регрессия. Без обучения выполнено чтение отчёта. Доступно 7 критериев.",
            "Линейная регрессия. Обучение модели не завершено (модель не обучена). Доступно 7 критериев.",
            "Linear regression. Training status: untrained (trained: false). Training was not performed. 7 criteria.",
            "Линейная регрессия, модель не обучена (критериев: 7).",
            "Linear regression, untrained (criteria: 7).",
            "Линейная регрессия, модель не обучена (trained: false). Доступно 7 критериев.\n"
            "Доступные критерии: 1) f_pvalue, 2) r2, 3) adj_r2, 4) aic, 5) aicc, 6) bic, 7) hqc.",
        ):
            with self.subTest(text=text):
                result = self.run_case(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

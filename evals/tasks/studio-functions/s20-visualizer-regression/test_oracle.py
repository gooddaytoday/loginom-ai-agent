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


TASK_ID = "s20-visualizer-regression"
PACKAGE = "regression_smoke.lgp"
INPUT_FILES = ()
TOOL = "dock_visualizer_regression"
ACTION = "visualizer.regression"
CHECK = "regression-read"
NODE = "5a3f77e2-144b-4b62-ae3c-f1b4208bfee1"
VIEW = "25adced1-9c2c-45ee-a42c-b003f689938c"
ARGS = {"action": "read", "node_id": NODE, "allow_untrained": True}
EFFECT_POSSIBLE = False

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
                 prohibited_action=False):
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
        events = [prepared, action]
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

    def assert_failed(self, check, **kwargs):
        result = self.run_case(**kwargs)
        self.assertEqual(result["verdict"], "FAIL", result)
        self.assertEqual([entry["id"] for entry in result["checks"] if not entry["passed"]], [check])

    def test_reads_expected_state(self):
        result = self.run_case()
        self.assertEqual(result["verdict"], "PASS", result)
        self.assertEqual(result["save_count"], 0)
        self.assertTrue(result["lgp_unchanged"])

    def test_rejects_receipt_from_another_workflow(self):
        self.assert_failed(CHECK, wrong_scope=True)

    def test_rejects_opening_same_name_in_another_directory(self):
        self.assert_failed(CHECK, opened_path="/qa_designer/inputs/" + PACKAGE)

    def test_rejects_save_even_when_hash_matches(self):
        self.assert_failed("no-save", save=True)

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
        self.assert_failed(CHECK, prohibited_action=True)

    def fixture_unit(self):
        with ZipFile(Path(__file__).with_name("fixtures") / PACKAGE) as archive:
            return ET.fromstring(archive.read("Unit_0/Unit.xml"))

    def test_seed_links_the_existing_report_to_the_component_port(self):
        unit = self.fixture_unit()
        model = unit.find(f'WorkFlow/Nodes/Item[@Guid="{NODE}"]')
        self.assertIsNotNone(model)
        self.assertIsNone(model.find("Component/Engine/TrainingResults"))
        view = unit.find(f'ModelViews/Nodes/Item[@Guid="{VIEW}"]')
        self.assertIsNotNone(view)
        self.assertEqual(view.get("VendorGuid"), "3f113f5e-420c-431f-ad16-43ee015f2af9")
        link, = unit.findall("ModelViews/Links/Item")
        self.assertEqual(link.find("SourcePort").attrib, {
            "NodeGuid": NODE, "PortGuid": "e98be5ba-c627-3a55-af82-a399dd13c73b",
        })
        self.assertEqual(link.find("TargetPort").attrib, {
            "NodeGuid": VIEW, "PortGuid": view.find("InputPorts/Item").get("Guid"),
        })

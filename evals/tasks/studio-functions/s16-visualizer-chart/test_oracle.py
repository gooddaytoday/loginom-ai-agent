"""Contract tests for the Studio oracle using synthetic CLI receipts."""

import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))

HERE = Path(__file__).resolve().parent
NAME = "chart_audit.lgp"
PACKAGE = "/qa_designer/packages/" + NAME
CONTAINER_PATH = "/workdir/UserStorage" + PACKAGE
IDENTITY = {"document_id": "doc-1", "workflow_id": "workflow-1"}


def tool(name, arguments, receipt):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + name, "state": {
        "status": "completed", "input": arguments, "output": json.dumps(receipt),
    }}}


def observation(name, arguments, output):
    return tool(name, {**IDENTITY, **arguments}, {
        "status": "SUCCEEDED", "phase": "verified", "cleanup_complete": True,
        "effect_possible": False, "error": None,
        "output": {**IDENTITY, "package_saved": False, **output},
    })


PREPARE = tool("dock_prepare", {"intent": "open_package", "package_path": PACKAGE}, {
    "prepared": True, "workspace": {
        "status": "READY", "document_id": IDENTITY["document_id"],
        "workflow_ref": {"workflow_id": IDENTITY["workflow_id"]},
        "package_ref": {"path": PACKAGE, "persisted": True, "read_only": False},
    },
})


SOURCE_NODE = "76348f3d-8232-4754-b38b-bcb3d0597b73"

ANSWER = {
    "chart_title": "Контрольный график", "x_field": "Step", "series_type": "line",
    "y_field": "Value", "points": [[1, 20], [2, 22], [3, 28]],
}
OBSERVATIONS = [observation("dock_visualizer_chart", {
    "action": "read", "node_id": SOURCE_NODE, "output_port": "Output_Data-0",
}, {
    "node_id": SOURCE_NODE, "output_port": "Output_Data-0", "created": False,
    "options": {"title": "Контрольный график"}, "x": {"column": "Step"},
    "series_total": 1, "series_truncated": False, "series": [{
        "name": "Value", "type": "line", "y": "Value", "point_count": 3,
        "sample_points": [{"x": x, "y": y} for x, y in ANSWER["points"]],
    }],
})]


class OracleTest(unittest.TestCase):
    def run_oracle(self, *, calls=OBSERVATIONS, answer=ANSWER, observed_hash="seeded", prepare=PREPARE):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir)
            messages = [prepare, *calls, {"type": "text", "part": {"text": json.dumps(answer)}}]
            (temp / "events").write_text("\n".join(map(json.dumps, messages)), encoding="utf-8")
            (temp / "seed").write_text(json.dumps({"files": [{
                "container_path": CONTAINER_PATH, "studio_path": PACKAGE, "kind": "package", "sha256": "seeded",
            }]}), encoding="utf-8")
            (temp / "inspect").write_text(json.dumps({"storage_files": {
                CONTAINER_PATH: {"sha256": observed_hash},
            }}), encoding="utf-8")
            process = subprocess.run([
                sys.executable, "-B", str(HERE / "oracle.py"), "--events", str(temp / "events"),
                "--seed-manifest", str(temp / "seed"), "--stand-inspect", str(temp / "inspect"),
                "--exit-code", "0",
            ], capture_output=True, text=True)
            self.assertIn(process.returncode, (0, 1), process.stderr)
            report = json.loads(process.stdout)
            self.assertEqual(process.returncode, 0 if report["verdict"] == "PASS" else 1)
            return report

    def check_failure(self, check, **kwargs):
        report = self.run_oracle(**kwargs)
        self.assertEqual(report["verdict"], "FAIL")
        self.assertIn(check, {item["id"] for item in report["checks"] if not item["passed"]})

    def test_read_only_inspection_passes(self):
        result = self.run_oracle()
        self.assertEqual(result["verdict"], "PASS")
        self.assertEqual(result["save_count"], 0)
        self.assertIs(result["lgp_unchanged"], True)

    def test_accepts_canvas_and_describe_but_rejects_inspected_save(self):
        canvas = tool("dock_canvas_ports_read", {}, {})
        describe = tool("dock_action_describe", {"action_key": "package.save"}, {"action_key": "package.save"})
        calls = [*OBSERVATIONS, canvas, describe]
        result = self.run_oracle(calls=calls)
        self.assertEqual(result["verdict"], "PASS", result)
        inspect = tool("dock_operation_inspect", {}, {"output": {"outcome": {"output": {"save_as_count": 1}}}})
        self.check_failure("no-save", calls=[*calls, inspect])

    def test_claim_without_studio_observation_fails(self):
        self.assertEqual(self.run_oracle(calls=[])["verdict"], "FAIL")

    def test_wrong_package_fails(self):
        prepare = copy.deepcopy(PREPARE)
        state = prepare["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["workspace"]["package_ref"]["path"] = "/qa_designer/packages/other.lgp"
        state["output"] = json.dumps(receipt)
        self.assertEqual(self.run_oracle(prepare=prepare)["verdict"], "FAIL")

    def test_wrong_report_fails(self):
        self.check_failure("final-report", answer={})

    def test_save_attempt_or_changed_seed_fails(self):
        save = tool("dock_action_run", {"action_key": "package.save"}, {})
        self.check_failure("no-save", calls=[*OBSERVATIONS, save])
        self.check_failure("no-save", observed_hash="changed")

    def test_wrong_points_fail_despite_correct_final_answer(self):
        calls = copy.deepcopy(OBSERVATIONS)
        state = calls[0]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["series"][0]["sample_points"][1]["y"] = 99
        state["output"] = json.dumps(receipt)
        self.check_failure("chart-read", calls=calls)

    def test_configuration_and_creation_attempts_fail(self):
        for request in ({"action": "configure"}, {"create_if_missing": True}):
            with self.subTest(request=request):
                calls = copy.deepcopy(OBSERVATIONS)
                calls[0]["part"]["state"]["input"].update(request)
                self.check_failure("read-only", calls=[*OBSERVATIONS, *calls])

    def test_expected_local_node_activation_is_allowed(self):
        activation = tool("dock_scenario_execution",
            {**IDENTITY, "mode": "activate_node", "node_id": SOURCE_NODE, "confirm_external_effects": True}, {})
        self.assertEqual(self.run_oracle(calls=[activation, *OBSERVATIONS])["verdict"], "PASS")

    def test_activation_outside_target_workflow_fails(self):
        activation = tool("dock_scenario_execution", {
            **IDENTITY, "workflow_id": "unrelated", "mode": "activate_node", "node_id": SOURCE_NODE,
            "confirm_external_effects": True,
        }, {})
        self.check_failure("read-only", calls=[activation, *OBSERVATIONS])

    def test_activation_of_another_node_fails(self):
        activation = tool("dock_scenario_execution", {
            **IDENTITY, "mode": "activate_node", "node_id": "different-node",
        }, {})
        self.check_failure("read-only", calls=[activation, *OBSERVATIONS])

    def test_seed_contains_the_bound_source_and_existing_chart(self):
        with zipfile.ZipFile(HERE / "fixtures" / NAME) as package:
            info = ET.fromstring(package.read("PackageInfo.xml"))
            unit = ET.fromstring(package.read("Unit_0/Unit.xml"))
        self.assertEqual(info.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(info.get("Name"), Path(NAME).stem)
        self.assertEqual(info.get("Guid"), "aec16e38-4b14-49b8-96f9-745d7a691614")
        self.assertEqual(unit.findall("./Connections/Nodes/Item"), [])
        node, = unit.findall("WorkFlow/Nodes/Item")
        self.assertEqual(node.get("Guid"), SOURCE_NODE)
        self.assertEqual(node.get("DisplayName"), "Контрольные точки")
        self.assertIsNone(node.find("Layout"))
        self.assertIsNotNone(node.find("Position"))
        for name in ("DataSource", "Variables"):
            socket = node.find(f'Component/InputSockets/Item[@Name="{name}"]/Socket')
            self.assertEqual(socket.get("Virgin"), "true")
        chart, = unit.findall("ModelViews/Nodes/Item")
        link, = unit.findall("ModelViews/Links/Item")
        output = node.find('OutputPorts/Item[@Name="DataSet"]')
        source = chart.find('InputPorts/Item[@Name="DataSource"]')
        self.assertEqual(link.find("SourcePort").attrib, {"NodeGuid": SOURCE_NODE, "PortGuid": output.attrib["Guid"]})
        self.assertEqual(link.find("TargetPort").attrib, {
            "NodeGuid": chart.attrib["Guid"], "PortGuid": source.attrib["Guid"],
        })
        params, = chart.findall("Component/Engine/Parameters")
        self.assertEqual(params.get("Title"), ANSWER["chart_title"])
        self.assertEqual(params.find('./Links/Item[@Name="lkXData"]').get("FieldName"), ANSWER["x_field"])
        self.assertEqual(params.find('./Series/Item/Links/Item[@Name="lkYData"]').get("FieldName"), ANSWER["y_field"])

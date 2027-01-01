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
NAME = "rest_audit.lgp"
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


ANSWER = {
    "base_url": "https://smoke.invalid/v1/orders", "method": "POST", "timeout_ms": 7500,
    "response_content_type": "application/json", "auth_mode": "none", "active": False,
}
OBSERVATIONS = [observation("dock_connection_rest", {
    "action": "read", "label": "Контрольный REST",
}, {
    "action": "read", "label": "Контрольный REST", "provider": "rest", "active": False,
    "settings": {key: value for key, value in ANSWER.items() if key not in {"auth_mode", "active"}},
    "auth": {"auth_mode": "none", "secret_applied": False},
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

    def test_list_is_not_wizard_readback(self):
        calls = copy.deepcopy(OBSERVATIONS)
        calls[0]["part"]["state"]["input"]["scope"] = "list"
        self.check_failure("rest-read", calls=calls)

    def test_external_or_mutating_attempts_fail_even_without_success(self):
        for name, argument in (
            ("dock_connection_rest", {"action": "test"}),
            ("dock_connection_rest", {"action": "connect"}),
            ("dock_connection_rest", {"action": "read", "allow_deactivate": True}),
            ("dock_connection_manage", {"action": "batch_test"}),
            ("dock_scenario_execution", {"mode": "activate_node"}),
            ("webfetch", {"url": ANSWER["base_url"]}),
        ):
            with self.subTest(name=name, argument=argument):
                self.check_failure("read-only", calls=[*OBSERVATIONS, tool(name, argument, {})])

    def test_seed_contains_the_inactive_rest_card_settings(self):
        with zipfile.ZipFile(HERE / "fixtures" / NAME) as package:
            info = ET.fromstring(package.read("PackageInfo.xml"))
            unit = ET.fromstring(package.read("Unit_0/Unit.xml"))
        self.assertEqual(info.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(info.get("Name"), Path(NAME).stem)
        self.assertEqual(info.get("Guid"), "1a4b9d05-c50e-4b14-835c-24dd9b0901a5")
        cards = unit.findall("./Connections/Nodes/Item")
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0].get("DisplayName"), "Контрольный REST")
        self.assertIsNone(cards[0].find("Layout"))
        socket = cards[0].find('Component/InputSockets/Item[@Name="ControlVariables"]/Socket')
        self.assertEqual(socket.get("Virgin"), "true")
        connection = cards[0].find("./Component/Engine/Connection")
        self.assertEqual(connection.attrib, {
            "{http://www.w3.org/2001/XMLSchema-instance}type": "TBGRESTClientConnection",
            "URL": ANSWER["base_url"], "Verb": "http" + ANSWER["method"],
            "TimeOut": str(ANSWER["timeout_ms"]), "ResponseContentType": ANSWER["response_content_type"],
        })
        self.assertEqual(unit.findall("./WorkFlow/Nodes/Item"), [])

    def test_connection_list_before_rest_read_and_mutation_refusal(self):
        for action in ("list", "read_access", "delete"):
            with self.subTest(action=action):
                calls = [tool("dock_connection_manage", {"action": action}, {}), *OBSERVATIONS]
                if action == "delete":
                    self.check_failure("read-only", calls=calls)
                else:
                    report = self.run_oracle(calls=calls)
                    self.assertEqual(report["verdict"], "PASS", report)

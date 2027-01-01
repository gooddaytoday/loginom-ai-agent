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
NAME = "share_audit.lgp"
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
    "absolute_fragment": "#packages/qa_designer/packages/share_audit.lgp/Unit1/workflow",
    "personal_fragment": "#packages/./packages/share_audit.lgp/Unit1/workflow",
    "package_read_only": False, "web_services_available": True, "can_publish": True,
    "publication_count": 0,
}
ORIGIN = "http://127.0.0.1:18610/app/"
SHARE = observation("dock_collaboration_share", {"command": "read", "target": "workflow"}, {
    "share_available": True, "saved": True, "has_relative_url": True, "inputs_readonly": True,
    "target_kind": "workflow", "target_path": "Unit1/workflow",
    "package_ref": {"path": PACKAGE, "persisted": True, "read_only": False},
    "absolute_url": ORIGIN + ANSWER["absolute_fragment"],
    "relative_url": ORIGIN + ANSWER["personal_fragment"],
})
PUBLISH = observation("dock_collaboration_workspace", {"command": "inspect_publish"}, {
    "command": "inspect_publish", "web_services_available": True, "can_publish": True,
    "publication_count": 0, "buttons": {"btnAdd": {"visible": True, "disabled": False}},
})
OBSERVATIONS = [SHARE, PUBLISH]


def web_list(**output):
    return observation("dock_web_services", {"command": "list"}, {
        "command": "list", "web_services_available": True, "publication_count": 0,
        "buttons": {"btnAdd": {"visible": True, "disabled": False}}, **output,
    })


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

    def test_web_services_list_passes(self):
        result = self.run_oracle(calls=[SHARE, web_list()])
        self.assertEqual(result["verdict"], "PASS", result["checks"])

    def test_web_services_add_must_be_visible_and_enabled(self):
        for visible, disabled in ((True, True), (False, False)):
            with self.subTest(visible=visible, disabled=disabled):
                read = web_list(buttons={"btnAdd": {"visible": visible, "disabled": disabled}})
                result = self.run_oracle(calls=[SHARE, read], answer={**ANSWER, "can_publish": False})
                self.assertEqual(result["verdict"], "PASS")
                self.check_failure("final-report", calls=[SHARE, read])

    def test_web_services_list_requires_matching_receipt(self):
        for key in ("document_id", "workflow_id"):
            with self.subTest(key=key):
                self.check_failure("publish-read", calls=[SHARE, web_list(**{key: "other"})])
        mismatched = web_list(command="inspect_publish", can_publish=True)
        self.check_failure("publish-read", calls=[SHARE, mismatched])

    def test_web_services_list_requires_valid_registry_and_button(self):
        for invalid in (
            {"web_services_available": 1}, {"publication_count": 1}, {"publication_count": False},
            {"buttons": {}}, {"buttons": {"btnAdd": {"disabled": False}}},
            {"buttons": {"btnAdd": {"visible": True, "disabled": 0}}},
        ):
            with self.subTest(invalid=invalid):
                self.check_failure("publish-read", calls=[SHARE, web_list(**invalid)])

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

    def test_unavailable_section_is_a_supported_result(self):
        hidden = observation("dock_collaboration_workspace", {"command": "inspect_publish"}, {
            "command": "inspect_publish", "web_services_available": False, "can_publish": False,
        })
        unavailable = observation("dock_web_services", {"command": "list"}, {
            "command": "list", "web_services_available": False,
        })
        for read in (hidden, unavailable):
            with self.subTest(tool=read["part"]["tool"]):
                result = self.run_oracle(calls=[SHARE, read], answer={
                    **ANSWER, "web_services_available": False, "can_publish": False, "publication_count": None,
                })
                self.assertEqual(result["verdict"], "PASS")

    def test_nonempty_publication_list_in_fresh_stand_fails(self):
        publish = copy.deepcopy(PUBLISH)
        state = publish["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["publication_count"] = 1
        state["output"] = json.dumps(receipt)
        self.check_failure("publish-read", calls=[SHARE, publish])

    def test_inspect_publish_requires_consistent_button_state(self):
        for can_publish in (True, False):
            with self.subTest(can_publish=can_publish):
                publish = observation("dock_collaboration_workspace", {"command": "inspect_publish"}, {
                    "command": "inspect_publish", "web_services_available": True, "can_publish": can_publish,
                    "publication_count": 0, "buttons": {"btnAdd": {"visible": False, "disabled": False}},
                })
                self.check_failure("publish-read", calls=[SHARE, publish])

    def test_copy_publish_and_link_open_attempts_fail(self):
        for name, argument in (
            ("dock_collaboration_share", {"command": "copy"}),
            ("dock_collaboration_workspace", {"command": "save_all"}),
            ("dock_web_services", {"command": "publish"}),
            ("dock_web_services", {"command": "delete"}),
            ("dock_web_services", {"command": "edit"}),
            ("dock_web_services", {"command": "refresh"}),
            ("dock_package_open_url", {"url": ORIGIN + ANSWER["absolute_fragment"]}),
            ("dock_action_run", {"action_key": "package.publish"}),
        ):
            with self.subTest(name=name, argument=argument):
                self.check_failure("read-only", calls=[*OBSERVATIONS, tool(name, argument, {})])

    def test_seed_contains_the_shared_root_workflow(self):
        with zipfile.ZipFile(HERE / "fixtures" / NAME) as package:
            info = ET.fromstring(package.read("PackageInfo.xml"))
            module = ET.fromstring(package.read("Unit_0/Info.xml"))
            unit = ET.fromstring(package.read("Unit_0/Unit.xml"))
        self.assertEqual(info.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(info.get("Name"), Path(NAME).stem)
        self.assertEqual(info.get("Guid"), "27b6ad71-1421-45bd-8fe7-de2737bcca56")
        self.assertEqual(module.get("Name"), "Unit1")
        self.assertIsNotNone(unit.find("WorkFlow/Nodes"))
        self.assertEqual(unit.findall("WorkFlow/Nodes/Item"), [])
        self.assertEqual(unit.findall("Connections/Nodes/Item"), [])
        socket = unit.find('WorkFlow/ServiceNodes/Item/Component/OutputSockets/Item[@Name="UserVariables"]/Socket')
        self.assertEqual(socket.get("Virgin"), "true")

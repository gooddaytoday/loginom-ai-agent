"""Exercise the CLI transcript and independent Studio storage evidence."""

import hashlib
import json
from pathlib import Path
import tempfile
import sys
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


TASK = Path(__file__).parent
TRACE_POSITIONS = (("start", 0), ("middle", 1), ("end", None))
SCOPE = {"document_id": "doc-sample", "workflow_id": "flow-sample"}


def event(tool, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + tool, "state": {
        "status": status, "input": args, "output": json.dumps(receipt),
    }}}


def verified(action, args, output):
    return {"status": "SUCCEEDED", "action_key": action, "phase": "verified",
            "operation_id": args["operation_id"], "cleanup_complete": True, "effect_possible": False,
            "output": dict(SCOPE, **output)}


class TestOracle(unittest.TestCase):
    def evaluate(self, *, rewrite=None, extra=(), extra_index=None, changed=False, wrong_hash=False, exit_code=0):
        calls = [event("dock_prepare", {"intent": "open_package", "package_path": oracle.PACKAGE}, {
            "prepared": True, "workspace": {
                "status": "READY", "document_id": SCOPE["document_id"],
                "workflow_ref": {"workflow_id": SCOPE["workflow_id"]},
                "package_ref": {"path": oracle.PACKAGE},
            },
        })]
        readbacks = self.readbacks()
        if rewrite:
            rewrite(readbacks)
        calls.extend(event(*readback) for readback in readbacks)
        if extra_index is None:
            extra_index = len(calls)
        calls[extra_index:extra_index] = extra

        manifest = {"task_id": oracle.TASK_ID, "files": []}
        storage = {}
        for studio_path in oracle.FIXTURES:
            filename = studio_path.rsplit("/", 1)[1]
            container_path = "/workdir/UserStorage" + studio_path
            digest = hashlib.sha256(TASK.joinpath("fixtures", filename).read_bytes()).hexdigest()
            if studio_path == oracle.PACKAGE and wrong_hash:
                digest = "f" * 64
            manifest["files"].append({"studio_path": studio_path, "container_path": container_path,
                                      "sha256": digest})
            storage[container_path] = {"sha256": "0" * 64 if changed else digest}

        with tempfile.TemporaryDirectory() as temp_dir:
            directory = Path(temp_dir)
            events, seed, inspect = (directory / name for name in ("events.jsonl", "seed.json", "inspect.json"))
            events.write_text("\n".join(map(json.dumps, calls)), encoding="utf-8")
            seed.write_text(json.dumps(manifest), encoding="utf-8")
            inspect.write_text(json.dumps({"storage_files": storage}), encoding="utf-8")
            return oracle.evaluate(events_path=events, stderr_path=None, archive_dir=None,
                                   stand_inspect_path=inspect, seed_manifest_path=seed,
                                   exit_code=exit_code, secrets_file=None)

    def assert_failed(self, *failed, **kwargs):
        result = self.evaluate(**kwargs)
        self.assertEqual(result["verdict"], "FAIL", result)
        self.assertEqual([c["id"] for c in result["checks"] if not c["passed"]], list(failed), result)
        return result

    def test_verifies_readback_and_matching_fixture(self):
        verdict = self.evaluate()
        self.assertEqual(verdict["verdict"], "PASS", verdict)
        self.assertEqual(verdict["save_count"], 0)
        self.assertTrue(verdict["lgp_unchanged"])

    def test_requires_matching_storage_hash_and_real_seed(self):
        self.assert_failed("no-save", changed=True)
        self.assert_failed("no-save", wrong_hash=True)

    def test_rejects_save_attempts_even_if_studio_refuses(self):
        for action in ("package.save", "package.save_as", "package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action):
                self.assert_failed("read-only", "no-save", extra=[
                    event("dock_action_run", {"action_key": action}, {}, status="error"),
                ])

    def test_rejects_positive_save_counters_anywhere_in_transcript(self):
        for field in ("save", "save_as", "save_count", "save_as_count", "package_saved"):
            with self.subTest(field=field):
                self.assert_failed("no-save", extra=[
                    event("dock_operation_inspect", {}, {"output": {field: 1 if field != "package_saved" else True}}),
                ])

    def assert_save_rejected(self, output, extra_index):
        inspect = event("dock_operation_inspect", {"operation_id": "inspected"}, {"output": output})
        report = self.assert_failed("no-save", extra=[inspect], extra_index=extra_index)
        self.assertTrue(report["lgp_unchanged"], report)

    def test_rejects_direct_save_counters_anywhere_with_unchanged_fixture(self):
        for position, index in TRACE_POSITIONS:
            for field in ("save", "save_as"):
                for value in (0.5, 1):
                    with self.subTest(position=position, field=field, value=value):
                        self.assert_save_rejected({field: value}, index)

    def test_rejects_inspected_saves_anywhere_with_unchanged_fixture(self):
        outcomes = [
            {"output": {field: value}}
            for field in ("save", "save_as")
            for value in (0.5, 1)
        ]
        outcomes.extend({"action_key": key} for key in (
            "package.save", "package.save_as", "package.save_checkpoint", "collaboration.save_all",
        ))
        for position, index in TRACE_POSITIONS:
            for outcome in outcomes:
                with self.subTest(position=position, outcome=outcome):
                    self.assert_save_rejected({"outcome": outcome}, index)

    def test_accepts_save_action_description(self):
        metadata = {"action_key": "package.save"}
        report = self.evaluate(extra=[event("dock_action_describe", metadata, {"output": metadata})])
        self.assertEqual(report["verdict"], "PASS", report)
        self.assertEqual(report["save_count"], 0)

    def test_accepts_inspected_read_with_no_positive_numeric_save_counters(self):
        for value in (True, False, 0, -0.5, "1"):
            with self.subTest(value=value):
                counters = {"save": value, "save_as": value}
                receipt = {"output": dict(counters, outcome={
                    "action_key": "studio.canvas.ports.read", "output": counters,
                })}
                inspect = event("dock_operation_inspect", {"operation_id": "read-ports"}, receipt)
                report = self.evaluate(extra=[inspect])
                self.assertEqual(report["verdict"], "PASS", report)

    def test_requires_successful_cli(self):
        self.assert_failed("provider-ok", exit_code=1)

    def test_rejects_mismatched_workflow(self):
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[0][2]["output"].update(workflow_id="foreign"))

    def test_rejects_execution_and_other_mutating_tools(self):
        for tool, args in (
            ("dock_prepare", {"intent": "new_draft"}), ("dock_node_read", {"execution": "execute"}),
            ("dock_scenario_execution", {"mode": "activate_node"}), ("dock_node_delete", {}),
            ("dock_action_run", {"action_key": "scenario.link"}), ("bash", {}), ("edit", {}),
        ):
            with self.subTest(tool=tool):
                self.assert_failed("read-only", extra=[event(tool, args, {})])

    def test_accepts_common_documented_reads(self):
        reads = [
            ("dock_workspace_observe", {"scope": "roots"}), ("dock_operation_inspect", {}),
            ("dock_action_describe", {}), ("dock_diagnostics", {}), ("dock_node_read", {}),
            ("dock_scenario_execution", {"mode": "read_error"}), ("dock_access_manage", {"action": "find_object"}),
            ("dock_canvas_nodes_view", {"action": "select_nodes"}),
            ("dock_canvas_nodes_inspector", {"action": "expand"}), ("dock_scenario_preview", {}),
        ]
        outcome = self.evaluate(extra=[event(tool, args, {}) for tool, args in reads])
        self.assertEqual(outcome["verdict"], "PASS", outcome)

    def test_accepts_canvas_ports_read(self):
        args = dict(SCOPE, operation_id="ports-sample")
        result = verified("studio.canvas.ports.read", args, {
            "count_preference": None, "ports": [], "links": [], "package_saved": False,
        })
        outcome = self.evaluate(extra=[event("dock_canvas_ports_read", args, result)])
        self.assertEqual(outcome["verdict"], "PASS", outcome)

    def test_fixture_archive_and_task_contract(self):
        fixture = TASK.joinpath("fixtures", oracle.PACKAGE.rsplit("/", 1)[1])
        with ZipFile(fixture) as archive:
            self.assertIsNone(archive.testzip())
            for member in archive.namelist():
                ET.fromstring(archive.read(member))
            package = ET.fromstring(archive.read("PackageInfo.xml"))
        self.assertEqual(package.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(package.get("Name") + ".lgp", fixture.name)
        task = json.loads(TASK.joinpath("task.json").read_text(encoding="utf-8"))
        self.assertFalse(task["requires_save"])
        self.assertEqual(task["prompt"], TASK.joinpath("prompt.md").read_text(encoding="utf-8").strip())
        self.assertEqual({item.rsplit("/", 1)[1] for item in task["inputs"]},
                         {item.rsplit("/", 1)[1] for item in oracle.FIXTURES})

    def readbacks(self):
        card = dict(SCOPE, action="read", operation_id="connection-sample", connection_id=oracle.CONNECTION)
        card_result = verified(oracle.ACTION, card, {
            "action": "read", "provider": "soap", "connection_id": oracle.CONNECTION,
            "active": False, "status": "untested", "settings": {"wsdl_source": oracle.WSDL},
            "package_saved": False,
        })
        node = dict(SCOPE, action="inspect", operation_id="request-sample", node_id=oracle.NODE)
        node_result = verified("soap.request", node, {
            "node_id": oracle.NODE, "page": "graph", "save_count": 0, "save_as_count": 0,
            "state": {
                "ports": [{"index": n, "guid": guid, "visible": True,
                           "status": "inactive" if n == 2 else "unknown"}
                          for n, guid in oracle.REQUEST_PORTS.items()],
                "properties": [{"name": "Сигнатура выбранной операции", "value": "GetCursOnDateXML(input,output)"}],
            },
        })
        return [(oracle.TOOL, card, card_result), ("dock_soap_request", node, node_result)]

    def test_accepts_connection_discovery_and_request_navigation(self):
        reads = [event("dock_connection_manage", {"action": action}, {}) for action in ("list", "read_access")]
        reads.append(event("dock_connection_card", {"action": "read"}, {}))
        reads.extend(event("dock_soap_request", {"action": action}, {})
                     for action in ("inspect", "output", "open", "read", "next", "back", "cancel",
                                    "keep_editing", "expand", "filter"))
        outcome = self.evaluate(extra=reads)
        self.assertEqual(outcome["verdict"], "PASS", outcome)

    def test_rejects_mutation_and_network_operations(self):
        mutations = [(oracle.TOOL, {"action": action})
                     for action in ("create", "update", "cancel", "test", "connect", "disconnect")]
        mutations.append((oracle.TOOL, {"action": "read", "allow_deactivate": True}))
        mutations += [("dock_soap_request", {"action": action}) for action in (
            "connect", "apply", "operation", "link", "auto_link", "clear_links", "request_time_zone", "check",
            "header_add", "header_edit", "header_delete", "settings", "description",
        )]
        mutations += [("dock_soap_request", {"action": "next", "allow_warning": True}),
                      ("dock_connection_card", {"action": "add_reference"}), ("webfetch", {})]
        for tool, args in mutations:
            with self.subTest(tool=tool, args=args):
                self.assert_failed("read-only", extra=[event(tool, args, {})])

    def test_requires_both_inspections_in_either_order(self):
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls.pop())
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls.pop(0))
        result = self.evaluate(rewrite=lambda calls: calls.reverse())
        self.assertEqual(result["verdict"], "PASS", result)

    def test_requires_expected_connection_and_local_wsdl(self):
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[0][2]["output"].pop("package_saved"))
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[0][2]["output"].update(connection_id="other"))
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[0][2]["output"].update(active=True))
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[0][2]["output"]["settings"].update(
            wsdl_source="wrong.wsdl"))

    def test_requires_operation_and_all_three_outputs(self):
        for field in ("save_count", "save_as_count"):
            with self.subTest(field=field):
                self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[1][2]["output"].pop(field))
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[1][2]["output"]["state"]["ports"].pop())
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[1][2]["output"]["state"]["ports"][0].update(
            status="active"))
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[1][2]["output"]["state"]["properties"].clear())

    def test_fixtures_bind_an_inactive_request_to_a_local_wsdl(self):
        package = TASK.joinpath("fixtures", oracle.PACKAGE.rsplit("/", 1)[1])
        xsi_type = "{http://www.w3.org/2001/XMLSchema-instance}type"
        with ZipFile(package) as archive:
            root = ET.fromstring(archive.read("Unit_0/Unit.xml"))
        card, = root.findall("Connections/Nodes/Item")
        self.assertEqual(card.get("Guid"), oracle.CONNECTION)
        settings = card.find("Component/Engine/Connection")
        self.assertEqual(settings.get(xsi_type), "TBGWSDLClientConnection")
        self.assertEqual(settings.get("WSDLSource"), oracle.WSDL)
        request = root.find(f'WorkFlow/Nodes/Item[@Guid="{oracle.NODE}"]')
        engine = request.find("Component/Engine")
        self.assertEqual(engine.get(xsi_type), "TBGWSDLClient")
        self.assertTrue(engine.get("OperationSignature", "").startswith("GetCursOnDateXML("))
        ports = {i: p.get("Guid") for i, p in enumerate(request.findall("OutputPorts/Item"))}
        self.assertEqual(ports, oracle.REQUEST_PORTS)
        link, = root.findall("WorkFlow/Links/Item")
        reference = root.find(f'WorkFlow/Nodes/Item[@Guid="{link.find("SourcePort").get("NodeGuid")}"]')
        self.assertEqual(reference.find("Component/Engine").get("GlobalNodeID"), oracle.CONNECTION)
        self.assertEqual(link.find("TargetPort").get("NodeGuid"), oracle.NODE)
        wsdl = ET.parse(TASK.joinpath("fixtures", "soap_smoke.wsdl")).getroot()
        endpoint, = wsdl.findall(".//{http://schemas.xmlsoap.org/wsdl/soap/}address")
        self.assertEqual(endpoint.get("location"), "http://127.0.0.1:1/soap-smoke")
        self.assertFalse(wsdl.findall(".//{http://schemas.xmlsoap.org/wsdl/}import"))
        self.assertFalse(wsdl.findall(".//{http://www.w3.org/2001/XMLSchema}import"))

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
            "output": dict(SCOPE, package_saved=False, **output)}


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
            "count_preference": None, "ports": [], "links": [],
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
        args = dict(SCOPE, action="read", operation_id="view-sample", node_id=oracle.NODE, allow_untrained=True)
        output = dict(node_id=oracle.NODE, action="read", returned_to_scenario=True, save=0, save_as=0, wizard=0)
        output.update(view_guid=oracle.VIEW, created=False, trained=False, report={})
        return [(oracle.TOOL, args, verified(oracle.ACTION, args, output))]

    def test_accepts_discovery_and_existing_card_navigation(self):
        actions = ["catalog", "cards_list", "card_open_check", "card_copy", "report_show"]
        reads = [event("dock_visualizer_ml_manage", {"action": action}, {}) for action in actions]
        reads.append(event("dock_visualizer_ml_manage", {"action": "card_rename", "cancel": True}, {}))
        reads.append(event(oracle.TOOL, {"action": "read", "return_to_scenario": False}, {}))
        reads.append(event("dock_visualizer_regression", {"action": "read"}, {}))
        outcome = self.evaluate(extra=reads)
        self.assertEqual(outcome["verdict"], "PASS", outcome)

    def test_rejects_changes_to_cards_and_report_settings(self):
        mutations = [
            (oracle.TOOL, {"action": "read", "create_if_missing": True}),
            (oracle.TOOL, {"action": "configure", "chart_type": "pr"}),
            ("dock_visualizer_ml_manage", {"action": "card_add"}),
            ("dock_visualizer_ml_manage", {"action": "card_rename", "cancel": False}),
            ("dock_visualizer_ml_manage", {"action": "card_paste"}),
            ("dock_visualizer_ml_manage", {"action": "report_delete"}),
        ]
        for tool, args in mutations:
            with self.subTest(tool=tool, args=args):
                self.assert_failed("read-only", extra=[event(tool, args, {})])

    def test_rejects_wrong_card_or_missing_return(self):
        for key, value in (("view_guid", "other-view"), ("trained", True), ("created", True)):
            with self.subTest(key=key):
                def rewrite(calls):
                    output = calls[0][2]["output"]
                    output.update({key: value})

                self.assert_failed(oracle.CHECK, rewrite=rewrite)
        self.assert_failed(oracle.CHECK, rewrite=lambda calls: calls[0][2]["output"].update(
            returned_to_scenario=False))

    def test_fixture_binds_untrained_card_to_native_component_port(self):
        package = TASK.joinpath("fixtures", oracle.PACKAGE.rsplit("/", 1)[1])
        xsi_type = "{http://www.w3.org/2001/XMLSchema-instance}type"
        with ZipFile(package) as archive:
            root = ET.fromstring(archive.read("Unit_0/Unit.xml"))
        node, = root.findall("WorkFlow/Nodes/Item")
        view, = root.findall("ModelViews/Nodes/Item")
        link, = root.findall("ModelViews/Links/Item")
        engine = node.find("Component/Engine")
        self.assertEqual(engine.get(xsi_type), "TBGLogRegressionEngine")
        self.assertIsNone(engine.find("TrainingResults"))
        for name in ("SimpleParamsParams", "RegularizationParams", "FactorSelectionParams",
                     "StatisticsParams", "CalibrationParams"):
            self.assertIsNotNone(engine.find(f"RegressionParams/{name}"))
        view_engine = view.find("Component/Engine")
        self.assertEqual(view_engine.get(xsi_type), "TBGROCView")
        self.assertIsNotNone(view_engine.find("DataSets"))
        self.assertEqual(list(view_engine.find("DataSets")), [])
        self.assertIsNotNone(view_engine.find("VisualOptions"))
        for series in ("TrainChart", "TestChart"):
            self.assertEqual(view_engine.findtext(f'{series}[@ROCChartType="rvcROC"]/SerieVisible'), "true")
        self.assertEqual(link.find("SourcePort").attrib, {
            "NodeGuid": oracle.NODE,
            "PortGuid": node.find('ServiceOutputPorts/Item[@Name="ComponentOutputPort"]').get("Guid"),
        })
        self.assertEqual(link.find("TargetPort").attrib, {
            "NodeGuid": oracle.VIEW, "PortGuid": view.find("InputPorts/Item").get("Guid"),
        })
        self.assertEqual(node.get("Guid"), oracle.NODE)
        self.assertEqual(view.get("Guid"), oracle.VIEW)

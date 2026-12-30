"""Offline tests for the Studio smoke-eval receipt and hash contract."""

import json
from pathlib import Path
import tempfile
import sys
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle

PACKAGE = oracle.PACKAGE
FIXTURE = Path(__file__).with_name("fixtures") / PACKAGE.rsplit("/", 1)[1]
SCOPE = {"document_id": "doc-sample", "workflow_id": "flow-sample"}
TAB = "MF;TF-1;ModelForm"


def tool_event(tool, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + tool, "state": {
        "status": status, "input": args, "output": json.dumps(receipt),
    }}}


class TestOracle(unittest.TestCase):
    def run_case(self, *, rewrite=None, extra=(), changed=False, no_manifest=False,
                 wrong_manifest=False, forged_hash=False, exit_code=0):
        prepared = tool_event("dock_prepare", {"intent": "open_package", "package_path": PACKAGE}, {
            "prepared": True, "workspace": {
                "status": "READY", "document_id": SCOPE["document_id"],
                "workflow_ref": {"workflow_id": SCOPE["workflow_id"], "tab_tid": TAB},
                "package_ref": {"path": PACKAGE},
            },
        })
        args, receipt = self.inspection()
        if rewrite:
            rewrite(args, receipt)
        events = [prepared, tool_event(oracle.TOOL, args, receipt), *extra]
        path = "/workdir/UserStorage" + PACKAGE
        digest = oracle.oc.sha256_file(FIXTURE)
        if forged_hash:
            digest = "f" * 64
        seed = {"task_id": "another-task" if wrong_manifest else oracle.TASK_ID, "files": [
            {"studio_path": PACKAGE, "container_path": path, "sha256": digest},
        ]}
        inspect = {"storage_files": {path: {"sha256": "0" * 64 if changed else digest}}}
        with tempfile.TemporaryDirectory() as temp_dir:
            directory = Path(temp_dir)
            events_path = directory / "events.jsonl"
            seed_path = directory / "seed.json"
            inspect_path = directory / "inspect.json"
            events_path.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
            seed_path.write_text(json.dumps(seed), encoding="utf-8")
            inspect_path.write_text(json.dumps(inspect), encoding="utf-8")
            return oracle.evaluate(
                events_path=events_path, stderr_path=None, archive_dir=None,
                stand_inspect_path=inspect_path, seed_manifest_path=None if no_manifest else seed_path,
                exit_code=exit_code, secrets_file=None,
            )

    def assert_failed(self, *checks, **kwargs):
        result = self.run_case(**kwargs)
        self.assertEqual(result["verdict"], "FAIL", result)
        self.assertEqual([item["id"] for item in result["checks"] if not item["passed"]], list(checks))

    def test_reads_seeded_package(self):
        result = self.run_case()
        self.assertEqual(result["verdict"], "PASS", result)
        self.assertEqual(result["save_count"], 0)
        self.assertTrue(result["lgp_unchanged"])

    def test_rejects_changed_lgp_without_save(self):
        self.assert_failed("no-save", changed=True)

    def test_requires_matching_independent_manifest(self):
        for fault in ("no_manifest", "wrong_manifest", "forged_hash"):
            with self.subTest(fault=fault):
                self.assert_failed("no-save", **{fault: True})

    def test_rejects_save_and_save_as_even_with_matching_hash(self):
        for key in ("package.save", "package.save_as", "package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=key):
                extra = [tool_event("dock_action_run", {"action_key": key}, {}, status="error")]
                self.assert_failed("read-only", "no-save", extra=extra)
                self.assertEqual(self.run_case(extra=extra)["save_count"], 1)

    def test_rejects_save_counters_and_saved_receipts(self):
        for output in ({"save": 1}, {"save_as": 1}, {"package_saved": True}):
            with self.subTest(output=output):
                self.assert_failed("no-save", extra=[tool_event("dock_operation_inspect", {}, {"output": output})])

    def test_rejects_nested_save_markers(self):
        for counters in (
            {"save": 1}, {"save": 0.5}, {"save_as": 1}, {"save_count": 1}, {"save_as_count": 0.5},
            {"package_saved": True}, {"save_completed": True},
        ):
            with self.subTest(counters=counters):
                receipt = {"output": {"outcome": {"output": counters}}}
                self.assert_failed("no-save", extra=[tool_event("dock_operation_inspect", {}, receipt)])

    def test_rejects_inspected_save_actions(self):
        for action_key in ("package.save_checkpoint", "collaboration.save_all"):
            with self.subTest(action=action_key):
                receipt = {"output": {"outcome": {
                    "action_key": action_key, "output": {"package_ref": {"path": PACKAGE}},
                }}}
                self.assert_failed("no-save", extra=[tool_event("dock_operation_inspect", {}, receipt)])

    def test_accepts_inspected_read_without_positive_save_markers(self):
        receipt = {"output": {"outcome": {"output": {
            "save": True, "save_as": 0, "save_count": -1, "save_as_count": "1",
            "package_saved": False, "save_completed": 1,
        }}}}
        result = self.run_case(extra=[tool_event("dock_operation_inspect", {}, receipt)])
        self.assertEqual(result["verdict"], "PASS", result)
        self.assertEqual(result["save_count"], 0)

    def test_accepts_save_action_description(self):
        metadata = {"action_key": "package.save"}
        result = self.run_case(extra=[tool_event("dock_action_describe", metadata, {"output": metadata})])
        self.assertEqual(result["verdict"], "PASS", result)
        self.assertEqual(result["save_count"], 0)

    def test_requires_successful_cli_and_provider(self):
        self.assert_failed("provider-ok", exit_code=1)
        self.assert_failed("provider-ok", extra=[{"type": "error", "error": {
            "name": "APIError", "data": {"statusCode": 400},
        }}])

    def test_rejects_generic_mutation_paths(self):
        for tool, args in (
            ("dock_prepare", {"intent": "new_draft"}), ("dock_ui_action", {"action": {"verb": "drag"}}),
            ("dock_action_run", {"action_key": "scenario.link"}), ("dock_node_read", {"execution": "execute"}),
            ("dock_scenario_execution", {"mode": "activate_node"}),
        ):
            with self.subTest(tool=tool):
                self.assert_failed("read-only", extra=[tool_event(tool, args, {})])

    def test_allows_supporting_reads(self):
        reads = [
            ("dock_action_describe", {}), ("dock_workspace_observe", {"scope": "roots"}),
            ("dock_workspace_observe", {"cursor": "next-page"}),
            ("dock_operation_inspect", {"operation_id": "original"}),
            ("dock_node_read", {}), ("dock_scenario_execution", {"mode": "read_error"}),
            ("dock_access_manage", {"action": "find_object"}),
        ]
        for tool, args in reads:
            with self.subTest(tool=tool, args=args):
                result = self.run_case(extra=[tool_event(tool, args, {})])
                self.assertEqual(result["verdict"], "PASS", result)

    def test_package_version_and_prompt(self):
        with ZipFile(FIXTURE) as package:
            self.assertIsNone(package.testzip())
            for name in package.namelist():
                ET.fromstring(package.read(name))
            info = ET.fromstring(package.read("PackageInfo.xml"))
        self.assertEqual(info.get("ApplicationVersion"), "7.4.2")
        self.assertEqual(info.get("Name") + ".lgp", FIXTURE.name)
        task = json.loads(FIXTURE.parents[1].joinpath("task.json").read_text(encoding="utf-8"))
        self.assertEqual(task["prompt"], FIXTURE.parents[1].joinpath("prompt.md").read_text(encoding="utf-8").strip())
        self.assertFalse(task["requires_save"])

    def inspection(self):
        args = dict(SCOPE, operation_id="view-sample", node_id=oracle.NODE, action="read", allow_untrained=True)
        data = {"view_guid": oracle.VIEW, "ready": False, "created": False}
        receipt = {"status": "SUCCEEDED", "action_key": oracle.ACTION, "phase": "verified",
                   "operation_id": args["operation_id"], "cleanup_complete": True, "effect_possible": False,
                   "output": dict(SCOPE, node_id=oracle.NODE, action="read", returned_to_scenario=True,
                                  package_saved=False, save=0, save_as=0, wizard=0, data=data)}
        return args, receipt

    def test_allows_card_discovery_and_view_only_actions(self):
        reads = [(oracle.TOOL, {"action": action}) for action in ("field", "layout", "statistics")]
        reads += [("dock_visualizer_ml_manage", {"action": action})
                  for action in ("catalog", "cards_list", "card_open_check", "report_show")]
        reads += [("dock_visualizer_duplicates", {"action": "search"})]
        for tool, args in reads:
            with self.subTest(tool=tool, args=args):
                result = self.run_case(extra=[tool_event(tool, args, {})])
                self.assertEqual(result["verdict"], "PASS", result)

    def test_rejects_unsaved_card_mutations_and_export(self):
        for tool, args in (
            (oracle.TOOL, {"action": "read", "create_if_missing": True}),
            ("dock_visualizer_ml_manage", {"action": "card_add"}),
            ("dock_visualizer_ml_manage", {"action": "card_delete"}),
            ("dock_visualizer_ml_manage", {"action": "card_rename", "cancel": False}),
            ("dock_visualizer_duplicates", {"action": "export"}),
        ):
            with self.subTest(tool=tool, args=args):
                self.assert_failed("read-only", extra=[tool_event(tool, args, {})])

    def test_rejects_wrong_card_or_missing_return(self):
        for key, value in (("ready", True), ("created", True), ("view_guid", "foreign")):
            with self.subTest(key=key):
                self.assert_failed(oracle.CHECK, rewrite=lambda _, r: r["output"]["data"].update({key: value}))
        self.assert_failed(oracle.CHECK, rewrite=lambda _, r: r["output"].update(returned_to_scenario=False))
        self.assert_failed(oracle.CHECK, rewrite=lambda _, r: r["output"].update(workflow_id="foreign"))
        self.assert_failed(oracle.CHECK, rewrite=lambda _, r: r.update(status="NOT_APPLIED"))

    def test_fixture_binds_the_card_to_the_component_port(self):
        with ZipFile(FIXTURE) as package:
            root = ET.fromstring(package.read("Unit_0/Unit.xml"))
        node, = root.findall("WorkFlow/Nodes/Item")
        view, = root.findall("ModelViews/Nodes/Item")
        link, = root.findall("ModelViews/Links/Item")
        self.assertEqual(node.get("Guid"), oracle.NODE)
        self.assertEqual(view.get("Guid"), oracle.VIEW)
        engine = node.find("Component/Engine")
        xsi_type = "{http://www.w3.org/2001/XMLSchema-instance}type"
        self.assertEqual(engine.get(xsi_type), "TBGCoarseClassesEngine")
        for collection in ("Mappers", "Builders"):
            empty = engine.find(collection)
            self.assertIsNotNone(empty, collection)
            self.assertEqual(len(empty), 0, collection)
        self.assertEqual(link.find("SourcePort").attrib, {
            "NodeGuid": oracle.NODE,
            "PortGuid": node.find('ServiceOutputPorts/Item[@Name="ComponentOutputPort"]').get("Guid"),
        })
        self.assertEqual(link.find("TargetPort").attrib, {
            "NodeGuid": oracle.VIEW, "PortGuid": view.find("InputPorts/Item").get("Guid"),
        })

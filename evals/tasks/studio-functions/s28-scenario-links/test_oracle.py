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

    def test_allows_canvas_ports_read(self):
        extra = [tool_event("dock_canvas_ports_read", {
            **SCOPE, "operation_id": "read-ports",
        }, {"effect_possible": False, "output": {"package_saved": False}})]
        result = self.run_case(extra=extra)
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
        prefix = "MF;TF-1;Graph;"
        nodes = [
            {"node_id": oracle.SOURCE, "node_ref": {"node_label": "Source"}},
            {"node_id": oracle.TARGET, "node_ref": {"node_label": "Sorted"}},
        ]
        return {"scope": "graph"}, {
            "status": "SUCCEEDED", "action_key": oracle.ACTION, "effect_possible": False,
            "output": {"observation_id": "sample-observation", "page": {"scope": "graph"},
                       "graph_identity": {"status": "observed", "native_prefix": prefix},
                       "package_identity": {"path": PACKAGE}, "workflow_ref": {"tab_tid": TAB},
                       "ui": {"truncated": {"nodes": False, "links": False}},
                       "nodes": nodes, "links": [prefix + "Source|Output_Data-0|Sorted|Input_Data-0"]},
        }

    def test_allows_default_observation_scope_with_full_graph(self):
        def as_default(args, receipt):
            args.clear()
            receipt["output"]["page"]["scope"] = "all"
        result = self.run_case(rewrite=as_default)
        self.assertEqual(result["verdict"], "PASS", result)

    def test_rejects_incomplete_or_unbound_graph(self):
        for key, value in (
            ("package_identity", {"path": "/qa_designer/packages/other.lgp"}),
            ("workflow_ref", {"tab_tid": "other-tab"}),
            ("graph_identity", {"status": "unobserved"}),
            ("ui", {"truncated": {"nodes": False, "links": True}}),
            ("nodes", []),
            ("links", []),
            ("links", ["MF;TF-1;Graph;Source|Output_Data-0|Sorted|Input_Data-1"]),
            ("links", ["MF;TF-1;Graph;Sorted|Output_Data-0|Source|Input_Data-0"]),
        ):
            with self.subTest(key=key, value=value):
                self.assert_failed(oracle.CHECK, rewrite=lambda _, receipt: receipt["output"].update({key: value}))

    def test_rejects_unsaved_link_edits(self):
        for tool in ("dock_scenario_link", "dock_scenario_link_retarget", "dock_scenario_link_remove",
                     "dock_scenario_insert_autolink", "dock_operation_recover"):
            with self.subTest(tool=tool):
                self.assert_failed("read-only", extra=[tool_event(tool, {}, {})])

    def test_fixture_link_targets_the_seeded_ports(self):
        with ZipFile(FIXTURE) as package:
            root = ET.fromstring(package.read("Unit_0/Unit.xml"))
        nodes = {node.get("Guid"): node for node in root.findall("WorkFlow/Nodes/Item")}
        self.assertEqual(set(nodes), {oracle.SOURCE, oracle.TARGET})
        link, = root.findall("WorkFlow/Links/Item")
        self.assertEqual(link.find("SourcePort").attrib, {
            "NodeGuid": oracle.SOURCE, "PortGuid": nodes[oracle.SOURCE].find("OutputPorts/Item").get("Guid"),
        })
        self.assertEqual(link.find("TargetPort").attrib, {
            "NodeGuid": oracle.TARGET, "PortGuid": nodes[oracle.TARGET].find("InputPorts/Item").get("Guid"),
        })

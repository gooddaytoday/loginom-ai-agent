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
FINAL_TEXT = "One table link: Source output 0 → Sorted input 0."


def tool_event(tool, args, receipt, status="completed"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + tool, "state": {
        "status": status, "input": args, "output": json.dumps(receipt),
    }}}


class TestOracle(unittest.TestCase):
    def run_case(self, *, rewrite=None, extra=(), changed=False, no_manifest=False,
                 wrong_manifest=False, forged_hash=False, exit_code=0, final_text=FINAL_TEXT):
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
        if final_text is not None:
            events.append({"type": "text", "part": {"text": final_text}})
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

    def test_accepts_russian_markdown_report_with_live_table_row(self):
        text = (
            "Открыт пакет /qa_designer/packages/links_smoke.lgp, прочитан граф сценария модуля Smoke.\n\n"
            "Обнаружена **1 табличная связь**:\n\n"
            "| Источник | Выходной порт | Приёмник | Входной порт |\n"
            "| --- | --- | --- | --- |\n"
            "| Source | **0** (`Output_Data-0`) | Sorted | **0** (`Input_Data-0`) |\n\n"
            "Нумерация портов начинается с нуля.\n"
            "Save и Save As не выполнялись."
        )
        result = self.run_case(final_text=text)
        self.assertEqual(result["verdict"], "PASS", result)

    def test_accepts_named_ports_and_no_additional_links(self):
        text = "Одна связь: **Source** (`Output_Data-0`) → _Sorted_ (`Input_Data-0`). Других связей нет."
        result = self.run_case(final_text=text)
        self.assertEqual(result["verdict"], "PASS", result)

    def test_accepts_linking_phrases_after_explicit_ports(self):
        for text in (
            "One table link: Source output 0 connects to Sorted input 0.",
            "Найдена 1 табличная связь: Source, выходной порт 0 подключён к Sorted, входной порт 0.",
        ):
            with self.subTest(text=text):
                result = self.run_case(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

    def test_rejects_negated_linking_phrases(self):
        for text in (
            "Source output 0 is not connected to Sorted input 0.",
            "Source, выходной порт 0 не подключён к Sorted, входной порт 0.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_accepts_ordered_link_in_prose_or_table(self):
        for text in (
            "Source (Output_Data-0) → Sorted (Input_Data-0)",
            "Source output 0 -> Sorted input 0",
            "Source output 0 to Sorted input 0",
            "Source (выходной порт 0) → Sorted (входной порт 0)",
            "Source (порт 0) → Sorted (порт 0)",
            "Source (0) → Sorted (0)",
            "Source (выход 0) -> Sorted (вход 0). Save=0, Save As=0.",
            "Источник: Source (выходной порт 0), приёмник: Sorted (входной порт 0).",
            "| Source | 0 | Sorted | 0 |",
            "Source output 0 → Sorted input 0, Узлы: 2, ошибок: 0.",
        ):
            with self.subTest(text=text):
                result = self.run_case(final_text=text)
                self.assertEqual(result["verdict"], "PASS", result)

    def test_rejects_wrong_direction_or_ports(self):
        for text in (
            "Обнаружена 1 табличная связь: | Source | 0 | Sorted | 1 |",
            "Обнаружена 1 табличная связь: | Source | 1 | Sorted | 0 |",
            "Обнаружена 1 табличная связь: Source, выход 0 → Sorted.",
            "| Sorted | 0 | Source | 0 |",
            "Sorted (Output_Data-0) → Source (Input_Data-0)",
            "Source (0) ← Sorted (0)",
            "Source (Input_Data-0) → Sorted (Input_Data-0)",
            "Source (Output_Data-0) → Sorted (Output_Data-0)",
            "Source (Output_Data-0, 1) → Sorted (Input_Data-0)",
            "Source (Output_Data-0) → Sorted (Input_Data-0, 2)",
            "Source (0) → Sorted (0). Указан также `Input_Data-1`.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_rejects_opposite_port_direction_in_endpoint(self):
        for text in (
            "Найдена 1 табличная связь: Source (входной порт 0) → Sorted (выходной порт 0)",
            "Source input 0 -> Sorted input 0",
            "Source output 0 -> Sorted output 0",
            "Source (Output_Data-0, входной порт 0) → Sorted (Input_Data-0)",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_rejects_non_port_zero_counts_in_endpoints(self):
        for text in (
            "Найдена 1 табличная связь: Source (0 строк) → Sorted (0 строк)",
            "Source (выход 0 строк) → Sorted (вход 0 строк)",
            "Source (0 rows) -> Sorted (0 rows)",
            "Source (0 записей) → Sorted (порт 0)",
            "Source output 0 → Sorted (0 columns)",
            "Source (Output_Data-0) → Sorted (0 cells)",
            "Source (0 файлов) → Sorted (Input_Data-0)",
            "Source (0) → Sorted (0 узлов)",
            "Source (0) → Sorted (0 ошибок)",
            "Source (0) → Sorted (0 errors)",
            "Source (rows: 0) → Sorted (0)",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_rejects_counters_or_numbers_outside_the_link_clause(self):
        for text in (
            "Подтверждена 1 табличная связь: Source → Sorted. Save=0, Save As=0.",
            "Найдена связь Source → Sorted. Ошибок: 0.",
            "Source output 0 → Sorted, Save As=0.",
            "Source output 0 → Sorted, save_count=0.",
            "Source output 0 → Sorted, save_as_count=0.",
            "Source output 0 → Sorted, errors: 0.",
            "Source output 0 → Sorted, Узлы: 0.",
            "Source (Save=0) → Sorted input 0.",
            "Source output 0 → Sorted\n0",
            "Source output 0. Sorted input 0.",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_rejects_missing_or_incomplete_final_report(self):
        for text in (
            None, "", "  ",
            "Одна связь: порт 0 → Sorted (0).",
            "Source (0) → узел на входе 0.",
            "Source (10) → Sorted (10).",
            "Source (0.5) → Sorted (0.5).",
            "Source (Output_Data-1) → Sorted (Input_Data-0).",
            "Data SourceFile (0) → Sorted (0).",
        ):
            with self.subTest(text=text):
                self.assert_failed("final-report", final_text=text)

    def test_rejects_contradictory_link_counts(self):
        for claim in (
            "Обнаружено **0 табличных связей**.", "Обнаружены 2 связи.", "Связи: 2.",
            "Связей нет.", "Нет табличных связей.", "Связи не обнаружены.", "Две связи.",
            "Нет ни одной табличной связи.", "Ни одной связи не обнаружено.", "Связей не было.",
            "No table links.", "Found 3 links.",
        ):
            with self.subTest(claim=claim):
                self.assert_failed("final-report", final_text=f"{claim} {FINAL_TEXT}")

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

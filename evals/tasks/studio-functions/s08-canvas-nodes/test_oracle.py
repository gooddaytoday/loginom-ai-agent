import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

TASK = Path(__file__).resolve().parent


def tool(name, inputs, output, status="SUCCEEDED"):
    return {"type": "tool_use", "part": {"type": "tool", "tool": f"loginom_{name}", "state": {
        "status": "completed", "input": inputs,
        "output": json.dumps({"status": status, "output": output}),
    }}}


class OracleTest(unittest.TestCase):
    def run_oracle(self, events, answer, *, changed=False):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            events_file = root / "events.jsonl"
            text = {"type": "text", "part": {"text": json.dumps(answer, ensure_ascii=False)}}
            events_file.write_text("\n".join(map(json.dumps, [*events, text])), encoding="utf-8")
            files = [{
                "kind": "package" if f.suffix == ".lgp" else "input",
                "studio_path": f"/qa_designer/{'packages' if f.suffix == '.lgp' else 'inputs'}/{f.name}",
                "sha256": hashlib.sha256(f.read_bytes()).hexdigest(),
            } for f in sorted((TASK / "fixtures").iterdir())]
            for f in files:
                f["container_path"] = "/workdir/UserStorage" + f["studio_path"]
            seed = root / "seed.json"
            seed.write_text(json.dumps({"files": files}), encoding="utf-8")
            storage = {f["container_path"]: {"sha256": f["sha256"]} for f in files}
            if changed:
                package = next(f for f in files if f["kind"] == "package")
                storage[package["container_path"]]["sha256"] = "0" * 64
            inspect = root / "inspect.json"
            inspect.write_text(json.dumps({"storage_files": storage}), encoding="utf-8")
            archive = root / "archive"
            archive.mkdir()
            with sqlite3.connect(archive / "fixture.db") as db:
                db.execute("CREATE TABLE session (id TEXT)")
            result = subprocess.run([
                sys.executable, "-B", str(TASK / "oracle.py"), "--events", str(events_file),
                "--seed-manifest", str(seed), "--stand-inspect", str(inspect),
                "--archive", str(archive), "--exit-code", "0",
            ], capture_output=True, text=True, check=False)
            self.assertIn(result.returncode, (0, 1), result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(result.returncode, 0 if report["verdict"] == "PASS" else 1)
            return report

    def test_reads_nodes_and_directed_link(self):
        report = self.run_oracle([observation()], ANSWER)
        self.assertEqual(report["verdict"], "PASS", report["failures"])
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_rejects_inspected_save_despite_unchanged_package(self):
        for outcome in (
            {"action_key": "package.save_checkpoint"},
            {"output": {"save": 1}},
            {"output": {"save_as": 1}},
            {"output": {"save_count": 0.5}},
            {"output": {"save_as_count": 1}},
            {"output": {"package_saved": True}},
            {"output": {"save_completed": True}},
        ):
            with self.subTest(outcome=outcome):
                inspect = tool("dock_operation_inspect", {}, {"outcome": outcome})
                report = self.run_oracle([observation(), inspect], ANSWER)
                self.assertEqual(report["save_count"], 1, report)
                self.assertTrue(report["lgp_unchanged"])
                self.assertEqual([check["id"] for check in report["checks"] if not check["passed"]],
                                 ["save_count_zero"])

    def test_accepts_save_description_and_zero_counters(self):
        describe = tool("dock_action_describe", {"action_key": "package.save"}, {"action_key": "package.save"})
        inspect = tool("dock_operation_inspect", {}, {"outcome": {"output": {
            "save": 0, "save_as": True, "save_as_count": "1", "save_count": -1,
            "package_saved": False, "save_completed": 1,
        }}})
        result = self.run_oracle([observation(), describe, inspect], ANSWER)
        self.assertEqual(result["verdict"], "PASS", result)
        self.assertEqual(result["save_count"], 0)

    def test_requires_complete_read_of_correct_package_and_link(self):
        for event in (
            observation(path="/qa_designer/packages/other.lgp"),
            observation(links=[]),
            observation(links=["MF;TF-1;Graph;Calc|Output_Data-0|Import|Input_Data-0"]),
            observation(status="NOT_APPLIED"),
        ):
            with self.subTest(event=event):
                report = self.run_oracle([event], ANSWER)
                self.assertTrue(any(f.startswith("canvas_observed:") for f in report["failures"]))

    def test_rejects_reversed_link_in_answer(self):
        wrong = {**ANSWER, "links": [["Calc", "Import"]]}
        report = self.run_oracle([observation()], wrong)
        self.assertTrue(any(f.startswith("final_report:") for f in report["failures"]))

    def test_rejects_canvas_mutation_without_save(self):
        mutation = tool("dock_canvas_nodes_label_edit", {}, {})
        report = self.run_oracle([observation(), mutation], ANSWER)
        self.assertTrue(any(f.startswith("read_only_canvas:") for f in report["failures"]))
        self.assertEqual(report["save_count"], 0)


    def test_rejects_save_even_with_unchanged_package(self):
        save = tool("dock_action_run", {"action_key": "package.save_as"}, {}, status="NOT_APPLIED")
        report = self.run_oracle([observation(), save], ANSWER)
        self.assertEqual(report["save_count"], 1)
        self.assertTrue(report["lgp_unchanged"])
        self.assertTrue(any(f.startswith("save_count_zero:") for f in report["failures"]))

    def test_rejects_changed_package_without_save(self):
        report = self.run_oracle([observation()], ANSWER, changed=True)
        self.assertEqual(report["save_count"], 0)
        self.assertFalse(report["lgp_unchanged"])
        self.assertTrue(any(f.startswith("lgp_unchanged:") for f in report["failures"]))


ANSWER = {"nodes": ["Import", "Calc"], "links": [["Import", "Calc"]]}


def observation(*, path="/qa_designer/packages/canvas_demo.lgp", links=None, status="SUCCEEDED"):
    return tool("dock_workspace_observe", {"scope": "graph"}, {
        "package_identity": {"path": path},
        "graph_identity": {"status": "observed", "native_prefix": "MF;TF-1;Graph;"},
        "nodes": [
            {"label_text": "Import", "node_ref": {"node_label": "Import"}},
            {"label_text": "Calc", "node_ref": {"node_label": "Calc"}},
            {"type": "variables.user", "node_ref": {"node_label": "VariablesNode"}},
        ],
        "links": ["MF;TF-1;Graph;Import|Output_Data-0|Calc|Input_Data-0"] if links is None else links,
        "ui": {"truncated": {"nodes": False, "links": False}},
    }, status=status)


if __name__ == "__main__":
    unittest.main()

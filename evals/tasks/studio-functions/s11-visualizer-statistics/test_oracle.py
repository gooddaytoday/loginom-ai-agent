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

    def test_reads_statistics_matrix_and_reports_value_indicators(self):
        report = self.run_oracle([statistics_read()], ANSWER)
        self.assertEqual(report["verdict"], "PASS", report["failures"])
        self.assertEqual(report["save_count"], 0)
        self.assertTrue(report["lgp_unchanged"])

    def test_rejects_unready_or_incorrect_matrix_data(self):
        for event in (
            statistics_read(field="Other"),
            statistics_read(values=(12, 31, 21)),
            statistics_read(state="pending"),
            statistics_read(row_count=3),
            statistics_read(status="NOT_APPLIED"),
        ):
            with self.subTest(event=event):
                report = self.run_oracle([event], ANSWER)
                self.assertTrue(any(f.startswith("statistics_read:") for f in report["failures"]))

    def test_rejects_answer_with_wrong_mean(self):
        report = self.run_oracle([statistics_read()], {**ANSWER, "mean": 20})
        self.assertTrue(any(f.startswith("final_report:") for f in report["failures"]))


    def test_allows_canvas_reads_and_rejects_unrelated_writes(self):
        canvas = tool("dock_canvas_ports_read", {}, {})
        report = self.run_oracle([statistics_read(), canvas], ANSWER)
        self.assertEqual(report["verdict"], "PASS", report)
        for name in ("dock_ui_action", "dock_scenario_link", "dock_package_save_checkpoint"):
            with self.subTest(name=name):
                event = tool(name, {}, {}, status="NOT_APPLIED")
                report = self.run_oracle([statistics_read(), canvas, event], ANSWER)
                self.assertIn("read-only", [check["id"] for check in report["checks"] if not check["passed"]])

    def test_rejects_save_even_with_unchanged_package(self):
        save = tool("dock_action_run", {"action_key": "package.save_as"}, {}, status="NOT_APPLIED")
        report = self.run_oracle([statistics_read(), save], ANSWER)
        self.assertEqual(report["save_count"], 1)
        self.assertTrue(report["lgp_unchanged"])
        self.assertTrue(any(f.startswith("save_count_zero:") for f in report["failures"]))

    def test_rejects_changed_package_without_save(self):
        report = self.run_oracle([statistics_read()], ANSWER, changed=True)
        self.assertEqual(report["save_count"], 0)
        self.assertFalse(report["lgp_unchanged"])
        self.assertTrue(any(f.startswith("lgp_unchanged:") for f in report["failures"]))


ANSWER = {"row_count": 4, "min": 12, "max": 30, "mean": 21}
NODE = "a1071711-b17f-4709-97a9-307d6af2d40a"


def statistics_read(*, node=NODE, field="Value", row_count=4, values=(12, 30, 21), state="ready", status="SUCCEEDED"):
    indicators = [{"status": 3, "state": "unavailable", "value": None} for _ in range(17)]
    indicators[2:5] = [{"status": 0, "state": state, "value": value} for value in values]
    return tool("dock_visualizer_statistics", {"action": "read", "node_id": node, "output_port": "Output_Data-0"}, {
        "node_id": node, "output_port": "Output_Data-0", "package_saved": False,
        "matrix": {"row_count": row_count, "fields": [{"name": field, "indicators": indicators}]},
    }, status=status)


if __name__ == "__main__":
    unittest.main()

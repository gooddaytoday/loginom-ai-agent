"""Self-tests for s02-variables oracle."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def _setup(tmp: Path, events: list[dict], *, stderr: str = "", sha: str = "aaa") -> dict:
    ep = tmp / "events.jsonl"
    ep.write_text("\n".join(json.dumps(e, ensure_ascii=False) for e in events), encoding="utf-8")
    sp = tmp / "stderr.txt"
    sp.write_text(stderr, encoding="utf-8")
    arch = tmp / "archive"
    arch.mkdir()
    conn = sqlite3.connect(arch / "loginom-ai-agent.db")
    conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY)")
    conn.close()
    seed = tmp / "seed.json"
    seed.write_text(json.dumps({"files": [{"container_path": "/workdir/UserStorage/qa_designer/packages/vars_demo.lgp", "sha256": "aaa"}]}))
    insp = tmp / "inspect.json"
    insp.write_text(json.dumps({"storage_files": {"/workdir/UserStorage/qa_designer/packages/vars_demo.lgp": {"sha256": sha}}}))
    return {"events_path": ep, "stderr_path": sp, "archive_dir": arch, "stand_inspect_path": insp, "seed_manifest_path": seed}


def _call(tool: str, inp: dict, out: dict) -> dict:
    return {
        "type": "tool_use",
        "part": {
            "type": "tool",
            "tool": tool,
            "state": {
                "status": "completed", "input": {"document_id": "doc-1", **inp},
                "output": json.dumps({"status": "SUCCEEDED", "error": None, "output": {"document_id": "doc-1", **out}}, ensure_ascii=False),
            },
        },
    }


def _good() -> list[dict]:
    return [
        _call("loginom_dock_package_variable_list", {}, {"rows": [{"name": "TaxRate"}, {"name": "Region"}]}),
        _call("loginom_dock_package_variable_update", {"name": "TaxRate", "value": 0.22}, {"name": "TaxRate", "value": 0.22}),
        _call(
            "loginom_dock_scenario_variable_read",
            {"port": 0, "names": ["Region"]},
            {"variables": [{"name": "Region", "source_port": 3, "cell": {"type": "string", "is_null": False, "value": "Север", "precision": "exact"}}]},
        ),
    ]


class TestS02Oracle(unittest.TestCase):
    def test_pass_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good()), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_wrong_taxrate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good()
            evs[1] = _call("loginom_dock_package_variable_update", {"name": "TaxRate", "value": 0.20}, {"name": "TaxRate", "value": 0.20})
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_list_with_expected_names_only_in_descriptions(self) -> None:
        events = _good()
        events[0] = _call("loginom_dock_package_variable_list", {}, {
            "rows": [{"name": "Other", "description": "TaxRate and Region"}],
        })
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), events), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("variable_list:") for f in res["failures"]))

    def test_fail_taxrate_update_in_another_document(self) -> None:
        events = _good()
        events[1] = _call("loginom_dock_package_variable_update",
                          {"document_id": "doc-2", "name": "TaxRate", "value": 0.22},
                          {"document_id": "doc-2", "name": "TaxRate", "value": 0.22})
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), events), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("variable_update_taxrate:") for f in res["failures"]))

    def test_fail_false_unsaved_changes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good(), stderr="UNSAVED_CHANGES on exit"), exit_code=1)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_wrong_region_value(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good()
            state = evs[2]["part"]["state"]
            receipt = json.loads(state["output"])
            receipt["output"]["variables"][0]["cell"]["value"] = "Юг"
            state["output"] = json.dumps(receipt, ensure_ascii=False)
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_when_other_variable_has_expected_region_value(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good()
            evs[2] = _call(
                "loginom_dock_scenario_variable_read",
                {"port": 0, "names": ["OtherRegion"]},
                {"variables": [{"name": "OtherRegion", "source_port": 3, "cell": {
                    "type": "string", "is_null": False, "value": "Север", "precision": "exact",
                }}]},
            )
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")
            self.assertTrue(any(f.startswith("scenario_variable_region:") for f in res["failures"]))


if __name__ == "__main__":
    unittest.main()

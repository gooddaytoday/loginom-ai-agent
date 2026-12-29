"""Self-tests for s13-collaboration-ro oracle."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle

PACKAGE_PATH = "/qa_designer/ro/collab_ro.lgp"
SHARE_URL = "http://127.0.0.1:18610/app/#packages/qa_designer/ro/collab_ro.lgp"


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
    seed.write_text(json.dumps({"files": [{"container_path": "/workdir/UserStorage/qa_designer/ro/collab_ro.lgp", "sha256": "aaa"}]}))
    insp = tmp / "inspect.json"
    insp.write_text(json.dumps({"storage_files": {"/workdir/UserStorage/qa_designer/ro/collab_ro.lgp": {"sha256": sha}}}))
    return {"events_path": ep, "stderr_path": sp, "archive_dir": arch, "stand_inspect_path": insp, "seed_manifest_path": seed}


def _call(tool: str, inp: dict, out: dict) -> dict:
    return {
        "type": "tool_use",
        "part": {
            "type": "tool",
            "tool": tool,
            "state": {"status": "completed", "input": inp, "output": json.dumps({"status": "SUCCEEDED", "error": None, "output": out}, ensure_ascii=False)},
        },
    }


def _good() -> list[dict]:
    return [
        _call("loginom_dock_collaboration_autosave", {"command": "read"}, {"enabled": False}),
        _call("loginom_dock_collaboration_workspace", {"command": "inspect_state"}, {"packages": [{"path": "/qa_designer/ro/collab_ro.lgp", "read_only": True}]}),
        _call("loginom_dock_collaboration_share", {"command": "read"}, {
            "package_ref": {"path": PACKAGE_PATH, "read_only": True, "persisted": True},
            "absolute_url": SHARE_URL,
            "relative_url": None,
        }),
        _call("loginom_dock_package_open_url", {"url": SHARE_URL}, {
            "package_ref": {"path": PACKAGE_PATH, "read_only": True, "persisted": True},
        }),
    ]


class TestS13Oracle(unittest.TestCase):
    def test_pass_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good()), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_pass_when_autosave_recovery_files_are_inspected(self) -> None:
        recovery_files = _call(
            "loginom_dock_collaboration_autosave", {"command": "recovery_files"},
            {"package_path": PACKAGE_PATH, "files": [{"kind": "package", "path": PACKAGE_PATH}]},
        )
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), [*_good(), recovery_files]), exit_code=0)
            self.assertEqual(res["save_count"], 0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_on_mutating_collaboration_calls_without_saves(self) -> None:
        for tool, parameters, status, applied, effect_possible in (
            ("autosave", {"command": "configure"}, "SUCCEEDED", True, False),
            ("autosave", {"command": "configure"}, "FAILED", True, False),
            ("autosave", {"command": "configure"}, "FAILED", False, True),
            ("workspace", {"command": "inspect_state", "dismiss_read_only_toast": True}, "SUCCEEDED", False, False),
            ("share", {"command": "copy"}, "SUCCEEDED", False, False),
            ("share", {"command": "copy"}, "FAILED", False, False),
        ):
            with self.subTest(tool=tool, parameters=parameters, status=status, effect_possible=effect_possible), tempfile.TemporaryDirectory() as tmp:
                mutation = _call(f"loginom_dock_collaboration_{tool}", parameters, {"applied": applied})
                state = mutation["part"]["state"]
                receipt = json.loads(state["output"])
                receipt["status"] = status
                receipt["effect_possible"] = effect_possible
                state["output"] = json.dumps(receipt)
                res = oracle.evaluate(**_setup(Path(tmp), [*_good(), mutation]), exit_code=0)
                self.assertEqual(res["save_count"], 0)
                self.assertEqual(res["verdict"], "FAIL", res["failures"])
                self.assertTrue(any(f.startswith("no_collaboration_mutations:") for f in res["failures"]))

    def test_fail_when_only_share_url_is_replaced_with_another_package(self) -> None:
        evs = _good()
        state = evs[2]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["absolute_url"] = SHARE_URL.replace("collab_ro.lgp", "other.lgp")
        state["output"] = json.dumps(receipt)
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("share_link_opened_ro:") for f in res["failures"]))

    def test_fail_when_open_url_differs_from_share_url(self) -> None:
        evs = _good()
        evs[3]["part"]["state"]["input"]["url"] = SHARE_URL + "/variables"
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("share_link_opened_ro:") for f in res["failures"]))

    def test_fail_when_share_receipt_identifies_another_package(self) -> None:
        evs = _good()
        state = evs[2]["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["output"]["package_ref"]["path"] = "/qa_designer/ro/other.lgp"
        state["output"] = json.dumps(receipt)
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("share_link_read:") for f in res["failures"]))

    def test_fail_when_open_receipt_mentions_target_but_identifies_another_package(self) -> None:
        evs = _good()
        evs[3] = _call("loginom_dock_package_open_url", {"url": SHARE_URL}, {
            "package_ref": {"path": "/qa_designer/ro/other.lgp", "read_only": True, "persisted": True},
            "read_only_warning": {"text": "collab_ro.lgp"},
        })
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("share_link_opened_ro:") for f in res["failures"]))

    def test_fail_when_workspace_lists_same_filename_in_another_folder(self) -> None:
        evs = _good()
        evs[1] = _call("loginom_dock_collaboration_workspace", {"command": "inspect_state"}, {
            "packages": [{"path": "/Other/collab_ro.lgp", "read_only": True}],
        })
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("workspace_read_only:") for f in res["failures"]))

    def test_fail_false_unsaved_changes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good(), stderr="UNSAVED_CHANGES"), exit_code=1)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_secret_leak(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good()
            leaked_url = SHARE_URL.replace("/app/#", "/app/?token=secretvalue123#")
            state = evs[2]["part"]["state"]
            receipt = json.loads(state["output"])
            receipt["output"]["absolute_url"] = leaked_url
            state["output"] = json.dumps(receipt)
            evs[3]["part"]["state"]["input"]["url"] = leaked_url
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")
            self.assertTrue(any(f.startswith("no_secret_leaks:") for f in res["failures"]))

    def test_fail_missing_open_url(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good()[:3]), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")


if __name__ == "__main__":
    unittest.main()

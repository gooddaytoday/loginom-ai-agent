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
    seed.write_text(json.dumps({"files": [{"container_path": "/workdir/UserStorage/Common/collab_ro.lgp", "sha256": "aaa"}]}))
    insp = tmp / "inspect.json"
    insp.write_text(json.dumps({"storage_files": {"/workdir/UserStorage/Common/collab_ro.lgp": {"sha256": sha}}}))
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
        _call("loginom_dock_collaboration_workspace", {"command": "inspect_state"}, {"packages": [{"path": "/Common/collab_ro.lgp", "read_only": True}]}),
        _call("loginom_dock_collaboration_share", {"command": "read"}, {"absolute_url": "http://127.0.0.1:18610/app/#packages/Common/collab_ro.lgp"}),
        _call("loginom_dock_package_open_url", {"url": "http://127.0.0.1:18610/app/#packages/Common/collab_ro.lgp"}, {"package_ref": {"path": "/Common/collab_ro.lgp", "read_only": True, "persisted": True}}),
    ]


class TestS13Oracle(unittest.TestCase):
    def test_pass_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good()), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_false_unsaved_changes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good(), stderr="UNSAVED_CHANGES"), exit_code=1)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_secret_leak(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good()
            evs[2] = _call("loginom_dock_collaboration_share", {"command": "read"}, {"absolute_url": "http://127.0.0.1:18610/app/?token=secretvalue123#packages/Common/collab_ro.lgp"})
            res = oracle.evaluate(**_setup(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")

    def test_fail_missing_open_url(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_setup(Path(tmp), _good()[:3]), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")


if __name__ == "__main__":
    unittest.main()

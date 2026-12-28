"""Self-tests for s01-access-manage oracle."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def _write_case(tmp: Path, events: list[dict], *, sha_after: str = "abc123", save: bool = False) -> dict:
    events_path = tmp / "events.jsonl"
    events_path.write_text("\n".join(json.dumps(e, ensure_ascii=False) for e in events), encoding="utf-8")
    stderr_path = tmp / "stderr.txt"
    stderr_path.write_text("", encoding="utf-8")
    archive = tmp / "archive"
    archive.mkdir()
    conn = sqlite3.connect(archive / "loginom-ai-agent.db")
    conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY)")
    conn.close()
    seed = tmp / "seed.json"
    seed.write_text(json.dumps({
        "files": [
            {"container_path": "/workdir/UserStorage/qa_designer/packages/base_mod.lgp", "sha256": "abc123"},
            {"container_path": "/workdir/UserStorage/qa_designer/packages/shared_lib.lgp", "sha256": "def456"},
        ]
    }), encoding="utf-8")
    inspect = tmp / "inspect.json"
    inspect.write_text(json.dumps({
        "storage_files": {
            "/workdir/UserStorage/qa_designer/packages/base_mod.lgp": {"sha256": sha_after},
            "/workdir/UserStorage/qa_designer/packages/shared_lib.lgp": {"sha256": "def456"},
        }
    }), encoding="utf-8")
    if save:
        events_path.write_text(
            events_path.read_text(encoding="utf-8") + "\n" + json.dumps({
                "type": "tool_use",
                "part": {
                    "type": "tool",
                    "tool": "loginom_dock_action_run",
                    "state": {"status": "completed", "input": {"action_key": "package.save_as"}, "output": "{}"},
                },
            }),
            encoding="utf-8",
        )
    return {
        "events_path": events_path,
        "stderr_path": stderr_path,
        "archive_dir": archive,
        "stand_inspect_path": inspect,
        "seed_manifest_path": seed,
    }


def _tool(action: str, inp: dict, out: dict) -> dict:
    return {
        "type": "tool_use",
        "sessionID": "ses-s01",
        "part": {
            "type": "tool",
            "tool": "loginom_dock_access_manage",
            "state": {
                "status": "completed",
                "input": {"action": action, **inp},
                "output": json.dumps({"status": "SUCCEEDED", "error": None, "output": {"applied": True, "package_saved": False, **out}}, ensure_ascii=False),
            },
        },
    }


def _good_events() -> list[dict]:
    module = {"module_id": "Unit1", "guid": "11111111-1111-1111-1111-111111111111", "label": "Выручка"}
    return [
        _tool("module_rename",
              {"document_id": "doc-1", "module_label": "Scenario", "new_label": "Выручка"},
              {"document_id": "doc-1", "module": {**module, "visibility": "public"}}),
        _tool("module_set_visibility",
              {"document_id": "doc-1", "module_id": module["guid"], "visibility": "internal"},
              {"document_id": "doc-1", "module": {**module, "visibility": "internal"}}),
        _tool("reference_add", {"document_id": "doc-1", "package_path": "/qa_designer/packages/shared_lib.lgp"},
              {"document_id": "doc-1", "reference": {"name": "shared_lib", "hint_path": "/qa_designer/packages/shared_lib.lgp"}}),
        _tool("package_properties_read", {"document_id": "doc-1"}, {"document_id": "doc-1", "version": "7.4.2", "locale": "ru_RU"}),
    ]


class TestS01Oracle(unittest.TestCase):
    def test_pass_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_write_case(Path(tmp), _good_events()), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_visibility_on_a_different_module_or_document(self) -> None:
        for document_id, module_id, guid in (
            ("doc-1", "Unit2", "22222222-2222-2222-2222-222222222222"),
            ("doc-2", "Unit1", "11111111-1111-1111-1111-111111111111"),
            ("doc-1", "Unit1", "22222222-2222-2222-2222-222222222222"),
        ):
            with self.subTest(document_id=document_id, module_id=module_id, guid=guid), tempfile.TemporaryDirectory() as tmp:
                evs = _good_events()
                evs[1] = _tool("module_set_visibility",
                               {"document_id": document_id, "module_id": guid, "visibility": "internal"},
                               {"document_id": document_id, "module": {
                                   "module_id": module_id, "guid": guid, "label": "Выручка", "visibility": "internal",
                               }})
                res = oracle.evaluate(**_write_case(Path(tmp), evs), exit_code=0)
                self.assertEqual(res["verdict"], "FAIL")
                self.assertTrue(any(failure.startswith("module_set_visibility:") for failure in res["failures"]))

    def test_pass_readonly_properties_applied_false(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            evs = _good_events()
            evs[-1] = _tool(
                "package_properties_read",
                {"document_id": "doc-1"},
                {"document_id": "doc-1", "applied": False, "version": "1.0.0", "locale": "ru_RU"},
            )
            res = oracle.evaluate(**_write_case(Path(tmp), evs), exit_code=0)
            self.assertEqual(res["verdict"], "PASS", res["failures"])

    def test_fail_reference_to_same_filename_in_another_folder(self) -> None:
        events = _good_events()
        other_path = "/qa_designer/other/shared_lib.lgp"
        events[2] = _tool("reference_add", {"document_id": "doc-1", "package_path": other_path}, {
            "document_id": "doc-1", "reference": {"name": "shared_lib", "hint_path": other_path},
        })
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_write_case(Path(tmp), events), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("reference_add:") for f in res["failures"]))

    def test_fail_properties_read_in_another_document(self) -> None:
        events = _good_events()
        events[-1] = _tool("package_properties_read", {"document_id": "doc-2"}, {"document_id": "doc-2", "locale": "ru_RU"})
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_write_case(Path(tmp), events), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL", res["failures"])
            self.assertTrue(any(f.startswith("package_properties_read:") for f in res["failures"]))

    def test_fail_http_400(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            events = [{"type": "error", "error": {"name": "APIError", "data": {"statusCode": 400, "message": "Invalid schema oneOf"}}}]
            res = oracle.evaluate(**_write_case(Path(tmp), events), exit_code=1)
            self.assertEqual(res["verdict"], "FAIL")
            self.assertTrue(any("HTTP_400" in e for e in res["provider_errors"]))

    def test_fail_mutated_lgp(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_write_case(Path(tmp), _good_events(), sha_after="changed"), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")
            self.assertFalse(res["lgp_unchanged"])

    def test_fail_unexpected_save(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = oracle.evaluate(**_write_case(Path(tmp), _good_events(), save=True), exit_code=0)
            self.assertEqual(res["verdict"], "FAIL")
            self.assertEqual(res["save_count"], 1)


if __name__ == "__main__":
    unittest.main()

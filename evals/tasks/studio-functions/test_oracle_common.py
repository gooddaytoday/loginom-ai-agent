"""Unit tests for shared Studio smoke-eval oracle helpers."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
import uuid
import zipfile
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle_common as oc


def _write_minimal_xlsx(path: Path, rows: list[list[object]]) -> None:
    strings: list[str] = []
    str_index: dict[str, int] = {}

    def intern(val: str) -> int:
        if val not in str_index:
            str_index[val] = len(strings)
            strings.append(val)
        return str_index[val]

    sheet_rows: list[str] = []
    for r_idx, row in enumerate(rows, start=1):
        cells: list[str] = []
        for c_idx, val in enumerate(row):
            col_letter = chr(ord("A") + c_idx)
            ref = f"{col_letter}{r_idx}"
            if isinstance(val, str):
                idx = intern(val)
                cells.append(f'<c r="{ref}" t="s"><v>{idx}</v></c>')
            elif isinstance(val, bool):
                cells.append(f'<c r="{ref}" t="b"><v>{1 if val else 0}</v></c>')
            elif val is None:
                cells.append(f'<c r="{ref}"/>')
            else:
                cells.append(f'<c r="{ref}"><v>{val}</v></c>')
        sheet_rows.append(f'<row r="{r_idx}">{"".join(cells)}</row>')

    shared_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + "".join(f"<si><t>{s}</t></si>" for s in strings)
        + "</sst>"
    )
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(sheet_rows)}</sheetData></worksheet>'
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("xl/sharedStrings.xml", shared_xml)
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)


class TestOracleCommon(unittest.TestCase):
    def test_receipt_requires_explicit_success(self) -> None:
        for receipt in (None, {}, {"output": {"ok": True}}, {"status": "FAILED"}):
            with self.subTest(receipt=receipt):
                self.assertFalse(oc.receipt_succeeded({"status": "completed", "receipt": receipt}))
        self.assertTrue(oc.receipt_succeeded({"status": "completed", "receipt": {"status": "SUCCEEDED", "error": None}}))

    def test_parse_events_and_save_detection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            events_path = Path(tmp) / "events.jsonl"
            lines = [
                json.dumps({
                    "type": "tool_use",
                    "sessionID": "ses-1",
                    "part": {
                        "type": "tool",
                        "tool": "loginom_dock_access_manage",
                        "state": {
                            "status": "completed",
                            "input": {"action": "module_rename"},
                            "output": json.dumps({"status": "SUCCEEDED", "output": {"package_saved": False}}),
                        },
                    },
                }),
                json.dumps({
                    "type": "tool_use",
                    "sessionID": "ses-1",
                    "part": {
                        "type": "tool",
                        "tool": "loginom_dock_action_run",
                        "state": {
                            "status": "completed",
                            "input": {"action_key": "package.save_as"},
                            "output": json.dumps({"status": "SUCCEEDED", "output": {"package_saved": True}}),
                        },
                    },
                }),
                json.dumps({"type": "text", "sessionID": "ses-1", "part": {"text": "Готово"}}),
            ]
            events_path.write_text("\n".join(lines), encoding="utf-8")
            parsed = oc.parse_events_file(events_path)
            self.assertEqual(parsed["session_id"], "ses-1")
            self.assertEqual(parsed["final_text"], "Готово")
            self.assertEqual(oc.count_save_calls(parsed), 1)
            self.assertEqual(len(oc.find_tool_calls(parsed, "dock_access_manage")), 1)

    def test_detect_provider_errors_http_400(self) -> None:
        events = {
            "errors": [{"name": "APIError", "message": "HTTP 400 invalid schema", "status_code": 400, "raw": ""}],
            "tool_calls": [],
        }
        self.assertIn("HTTP_400:APIError", oc.detect_provider_errors(events, ""))

    def test_detect_secret_leaks(self) -> None:
        self.assertEqual(oc.detect_secret_leaks(["clean output"], ["supersecretpass"]), [])
        self.assertTrue(oc.detect_secret_leaks(["Bearer abcdefghijklmnopqrstuvwxyz12345"]))
        self.assertTrue(oc.detect_secret_leaks(["oops supersecretpass leaked"], ["supersecretpass"]))
        self.assertTrue(oc.detect_secret_leaks(["https://stand.local/app?token=abc123def"]))
        with tempfile.TemporaryDirectory() as tmp:
            sf = Path(tmp) / "secrets.json"
            sf.write_text(json.dumps({
                "url": "http://127.0.0.1:18610/app/",
                "username": "qa_designer",
                "password": "OnlyThisPassword123",
                "api_key": "OnlyThisKey456",
            }), encoding="utf-8")
            self.assertEqual(sorted(oc.load_literal_secrets(sf)), ["OnlyThisKey456", "OnlyThisPassword123"])

    def test_prepared_smoke_readback_must_match_the_call(self):
        scope = {"document_id": "doc-1", "workflow_id": "flow-1"}
        package = "/qa/packages/example.lgp"
        prepare = smoke_event("dock_prepare", {}, {
            "prepared": True, "workspace": {
                "status": "READY", "target_verified": True, "document_id": scope["document_id"],
                "workflow_ref": {"workflow_id": scope["workflow_id"]}, "package_ref": {"path": package},
            },
        })
        tool = "dock_scenario_notes"
        inputs = {**scope, "action": "read", "operation_id": "notes-read"}
        output = {**scope, "action": "read", "package_saved": False}
        receipt = {"status": "SUCCEEDED", "action_key": "scenario.notes",
                   "operation_id": inputs["operation_id"], "output": output}
        for name, patch, reply, accepted in (
            ("valid", {}, receipt, True),
            ("flat", {}, {**receipt, "output": None, **output}, False),
            ("wrong tool", {}, {**receipt, "action_key": "connection.sqlite"}, False),
            ("wrong operation", {}, {**receipt, "operation_id": "stale-read"}, False),
            ("wrong request scope", {"workflow_id": "elsewhere"}, receipt, False),
            ("wrong receipt scope", {}, {**receipt, "output": {**output, "document_id": "another-doc"}}, False),
            ("wrong action", {}, {**receipt, "output": {**output, "action": "annotation_delete"}}, False),
            ("missing action", {}, {**receipt, "output": {**scope, "package_saved": False}}, False),
        ):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                event = smoke_event(tool, {**inputs, **patch}, output)
                event["part"]["state"]["output"] = json.dumps(reply)
                events_path = Path(tmp) / "events.jsonl"
                events_path.write_text("\n".join(map(json.dumps, (prepare, event))), encoding="utf-8")
                events = oc.parse_events_file(events_path)
                self.assertEqual(bool(list(oc.prepared_smoke_outputs(events, package, tool))), accepted)

    def test_verify_seed_files_unchanged(self) -> None:
        seed = {"files": [{"container_path": "/workdir/UserStorage/qa/a.lgp", "sha256": "aaa"}]}
        good = {"storage_files": {"/workdir/UserStorage/qa/a.lgp": {"sha256": "aaa"}}}
        bad = {"storage_files": {"/workdir/UserStorage/qa/a.lgp": {"sha256": "bbb"}}}
        self.assertTrue(oc.verify_seed_files_unchanged(good, seed)[0])
        self.assertFalse(oc.verify_seed_files_unchanged(bad, seed)[0])
        self.assertFalse(oc.verify_seed_files_unchanged({"storage_files": {}}, seed)[0])

    def test_read_xlsx_stdlib_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            xlsx = Path(tmp) / "sample.xlsx"
            expected = [["OrderId", "Amount"], [1, 123.5], [2, 99.0]]
            _write_minimal_xlsx(xlsx, expected)
            self.assertEqual(oc.read_xlsx_rows_stdlib(xlsx), expected)

    def test_inspect_archived_db(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "loginom-ai-agent.db"
            conn = sqlite3.connect(db)
            conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY)")
            conn.commit()
            conn.close()
            ok, detail = oc.inspect_archived_db(Path(tmp))
            self.assertTrue(ok, detail)
            self.assertIn("session_tables=True", detail)

    def test_inspect_archived_wal_db_and_extract_provider_errors(self) -> None:
        import shutil

        with tempfile.TemporaryDirectory() as tmp:
            src_dir = Path(tmp) / "src"
            arc_dir = Path(tmp) / "archive"
            src_dir.mkdir()
            arc_dir.mkdir()
            db = src_dir / "loginom-ai-agent.db"
            conn = sqlite3.connect(db)
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA wal_autocheckpoint=0")
            conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY)")
            conn.execute("CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT)")
            conn.execute(
                "INSERT INTO message (id, data) VALUES (?, ?)",
                (
                    "msg-1",
                    json.dumps({
                        "role": "assistant",
                        "error": {"name": "APIError", "data": {"message": "bad request", "statusCode": 400}},
                    }),
                ),
            )
            conn.commit()
            for suffix in ("", "-wal", "-shm"):
                p = Path(f"{db}{suffix}")
                if p.is_file():
                    shutil.copy2(p, arc_dir / p.name)
            conn.close()

            ok, detail = oc.inspect_archived_db(arc_dir)
            self.assertTrue(ok, detail)
            self.assertIn("session_tables=True", detail)
            errs = oc.detect_provider_errors({"errors": [], "tool_calls": []}, "", archive_dir=arc_dir)
            self.assertEqual(errs, ["HTTP_400:APIError"])


def smoke_event(tool, inputs, output, *, status="SUCCEEDED"):
    """Build a CLI event with the installed adapter's receipt shape."""
    reply = output
    if tool != "dock_prepare":
        inputs = {"operation_id": uuid.uuid4().hex, **inputs}
        reply = {
            "status": status, "output": output,
            "action_key": oc.SMOKE_ACTION_KEYS[tool],
            "operation_id": inputs["operation_id"],
        }
    return {"type": "tool_use", "part": {"type": "tool", "tool": "loginom_" + tool, "state": {
        "status": "completed", "input": inputs, "output": json.dumps(reply, ensure_ascii=False),
    }}}


def evaluate_smoke(oracle, events, *, exit_code=0, changed_file=None, final_text=None):
    """Run the real oracle against temporary attempt artifacts and fixture hashes."""
    scope = {"document_id": "doc-1", "workflow_id": "flow-1"}
    package_path = "/qa_designer/packages/" + oracle.PACKAGE
    prepare = smoke_event("dock_prepare", {"intent": "open_package", "package_path": package_path}, {
        "prepared": True, "workspace": {
            "status": "READY", "target_verified": True, "document_id": scope["document_id"],
            "workflow_ref": {"workflow_id": scope["workflow_id"]}, "package_ref": {"path": package_path},
        },
    })
    package_dir = Path(oracle.__file__).parent
    records = [{
        "name": item.name,
        "studio_path": package_path if item.suffix == ".lgp" else "/qa_designer/inputs/" + item.name,
        "sha256": oc.sha256_file(item),
    } for item in sorted((package_dir / "fixtures").iterdir()) if item.is_file()]
    for record in records:
        record["container_path"] = "/workdir/UserStorage" + record["studio_path"]

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        event_path, manifest, inspect = (root / name for name in ("events.jsonl", "seed.json", "inspect.json"))
        trace = [prepare, *events]
        if final_text is not None:
            trace.append({"type": "text", "part": {"text": final_text}})
        event_path.write_text("\n".join(map(json.dumps, trace)), encoding="utf-8")
        manifest.write_text(json.dumps({"task_id": oracle.TASK_ID, "files": records}), encoding="utf-8")
        inspect.write_text(json.dumps({"storage_files": {
            row["container_path"]: {"sha256": "wrong" if row["name"] == changed_file else row["sha256"]}
            for row in records
        }}), encoding="utf-8")
        return oracle.evaluate(
            events_path=event_path, stderr_path=None, archive_dir=None,
            stand_inspect_path=inspect, seed_manifest_path=manifest, exit_code=exit_code,
        )


if __name__ == "__main__":
    unittest.main()

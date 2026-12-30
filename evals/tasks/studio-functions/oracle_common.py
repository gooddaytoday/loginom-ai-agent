#!/usr/bin/env python3
"""Shared independent oracle helpers for Studio 7.4.2 smoke-evals."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import shutil
import sqlite3
import tempfile
import zipfile
from pathlib import Path
from typing import Any
import xml.etree.ElementTree as ET


SAVE_ACTION_KEYS = frozenset({
    "package.save",
    "package.save_as",
    "package.save_checkpoint",
    "collaboration.save_all",
})

SECRET_PATTERNS = (
    re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]{20,}", re.IGNORECASE),
    re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
    re.compile(r'"(?:password|refresh_token|access_token|id_token|apiKey|api_key)"\s*:\s*"(?!\s*"|<REDACTED>)[^"]{4,}"', re.IGNORECASE),
    re.compile(r"(?:OpenIDSecret|ClientSecret)\s*=\s*\"(?!\"|<REDACTED>)[^\"]{4,}\"", re.IGNORECASE),
    re.compile(r"https?://[^/\s:@]+:[^/\s:@]+@"),
    re.compile(r"[?&](?:token|access_token|password|api_key|secret)=[^&\s\"']+", re.IGNORECASE),
)

PROVIDER_ERROR_NAME_RE = re.compile(r"\b(APIError|ProviderAuthError|ProviderModelNotFoundError|ProviderInitError)\b")
HTTP_400_RE = re.compile(r"\b(?:HTTP\s*400|statusCode[\"']?\s*[:=]\s*400|status\s*400|Bad Request)\b", re.IGNORECASE)
IPC_TIMEOUT_RE = re.compile(r"\b(LOGINOM_CALL_UNCERTAIN|ETIMEDOUT|IPC timeout)\b", re.IGNORECASE)
UNSAVED_CHANGES_RE = re.compile(r"\bUNSAVED_CHANGES\b")


def normalize_tool_name(name: str) -> str:
    if name.startswith("loginom_"):
        return name[len("loginom_"):]
    return name


def parse_json_safe(text: str) -> Any:
    try:
        return json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return None


def first_json_object(text: str) -> dict[str, Any] | None:
    stripped = (text or "").lstrip()
    if not stripped.startswith("{"):
        return None
    depth = 0
    quoted = False
    escaped = False
    for idx, ch in enumerate(stripped):
        if quoted:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                quoted = False
            continue
        if ch == '"':
            quoted = True
        elif ch in "{[":
            depth += 1
        elif ch in "}]":
            depth -= 1
            if depth == 0:
                parsed = parse_json_safe(stripped[: idx + 1])
                return parsed if isinstance(parsed, dict) else None
    return None


def parse_events_file(events_path: Path) -> dict[str, Any]:
    raw_text = events_path.read_text(encoding="utf-8", errors="replace") if events_path.is_file() else ""
    tool_calls: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    final_texts: list[str] = []
    session_id: str | None = None

    for line in raw_text.splitlines():
        line = line.strip()
        if not line:
            continue
        event = parse_json_safe(line)
        if not isinstance(event, dict):
            continue
        if session_id is None and isinstance(event.get("sessionID"), str):
            session_id = event["sessionID"]
        etype = event.get("type")
        if etype == "tool_use":
            part = event.get("part")
            if isinstance(part, dict) and part.get("type") == "tool":
                state = part.get("state") if isinstance(part.get("state"), dict) else {}
                tool_name = str(part.get("tool") or "")
                tool_input = state.get("input") if isinstance(state.get("input"), dict) else {}
                output_text = str(state.get("output") or "")
                receipt = first_json_object(output_text)
                tool_calls.append({
                    "tool": tool_name,
                    "short_tool": normalize_tool_name(tool_name),
                    "status": str(state.get("status") or ""),
                    "input": tool_input,
                    "output_text": output_text,
                    "receipt": receipt,
                    "error": state.get("error"),
                })
        elif etype == "error":
            err = event.get("error") if isinstance(event.get("error"), dict) else {}
            data = err.get("data") if isinstance(err.get("data"), dict) else {}
            errors.append({
                "name": str(err.get("name") or ""),
                "message": str(data.get("message") or ""),
                "status_code": data.get("statusCode"),
                "raw": json.dumps(err, ensure_ascii=False),
            })
        elif etype == "text":
            part = event.get("part")
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                final_texts.append(part["text"])

    return {
        "raw_text": raw_text,
        "session_id": session_id,
        "tool_calls": tool_calls,
        "errors": errors,
        "final_text": final_texts[-1] if final_texts else "",
        "all_texts": final_texts,
    }


def extract_receipt_payload(receipt: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(receipt, dict):
        return {}
    output = receipt.get("output")
    if isinstance(output, dict):
        return output
    return receipt


def receipt_succeeded(call: dict[str, Any]) -> bool:
    receipt = call.get("receipt")
    return (
        call.get("status") == "completed"
        and isinstance(receipt, dict)
        and receipt.get("status") == "SUCCEEDED"
        and receipt.get("error") in (None, "")
    )


def find_tool_calls(events: dict[str, Any], *short_names: str) -> list[dict[str, Any]]:
    wanted = {normalize_tool_name(name) for name in short_names}
    return [call for call in events["tool_calls"] if call["short_tool"] in wanted]


def count_save_calls(events: dict[str, Any]) -> int:
    count = 0
    for call in events["tool_calls"]:
        short = call["short_tool"]
        inp = call["input"]
        action_key = str(inp.get("action_key") or "")
        command = str(inp.get("command") or "")
        payload = extract_receipt_payload(call.get("receipt"))
        is_save = (
            (short == "dock_action_run" and action_key in SAVE_ACTION_KEYS)
            or (short == "dock_collaboration_workspace" and command == "save_all")
            or short in {"dock_package_save", "dock_package_save_as"}
            or action_key in SAVE_ACTION_KEYS
            or payload.get("package_saved") is True
        )
        if is_save:
            count += 1
    return count


def detect_provider_errors(events: dict[str, Any], stderr_text: str, archive_dir: Path | None = None) -> list[str]:
    found: list[str] = []
    combined_errors = [*events["errors"], *extract_archived_db_errors(archive_dir)]
    for err in combined_errors:
        code = err.get("status_code")
        name = err.get("name") or ""
        msg = err.get("message") or ""
        if code == 400 or HTTP_400_RE.search(msg) or HTTP_400_RE.search(err.get("raw") or ""):
            found.append(f"HTTP_400:{name or 'error'}")
        elif PROVIDER_ERROR_NAME_RE.search(name) or code in (401, 403, 404, 429, 500, 502, 503):
            found.append(f"{name or 'APIError'}:{code or 'unknown'}")
    if stderr_text and (PROVIDER_ERROR_NAME_RE.search(stderr_text) or HTTP_400_RE.search(stderr_text)):
        found.append("STDERR_PROVIDER_ERROR")
    return sorted(set(found))


def detect_ipc_timeouts(events: dict[str, Any], stderr_text: str) -> list[str]:
    hits: list[str] = []
    for call in events["tool_calls"]:
        err_text = json.dumps({"error": call.get("error"), "receipt": call.get("receipt")}, ensure_ascii=False)
        if IPC_TIMEOUT_RE.search(err_text):
            hits.append(f"{call['short_tool']}:timeout_or_uncertain")
    if stderr_text and IPC_TIMEOUT_RE.search(stderr_text):
        hits.append("stderr:timeout_or_uncertain")
    return sorted(set(hits))


def detect_unsaved_changes_failure(events: dict[str, Any], stderr_text: str, exit_code: int) -> bool:
    if exit_code == 0:
        return False
    combined = "\n".join([
        stderr_text or "",
        *(err.get("raw") or "" for err in events["errors"]),
        events.get("final_text") or "",
    ])
    return bool(UNSAVED_CHANGES_RE.search(combined))


def detect_secret_leaks(texts: list[str], literal_secrets: list[str] | None = None) -> list[str]:
    findings: list[str] = []
    joined = "\n".join(texts)
    for idx, pattern in enumerate(SECRET_PATTERNS):
        if pattern.search(joined):
            findings.append(f"pattern_{idx}")
    for idx, secret in enumerate(literal_secrets or []):
        if secret and len(secret) >= 6 and secret in joined:
            findings.append(f"literal_{idx}")
    return sorted(set(findings))


def verify_seed_files_unchanged(stand_inspect: dict[str, Any] | None, seed_manifest: dict[str, Any] | None) -> tuple[bool, str]:
    if not isinstance(seed_manifest, dict):
        return False, "seed_manifest missing"
    if not isinstance(stand_inspect, dict):
        return False, "stand_inspect missing"
    storage = stand_inspect.get("storage_files")
    if not isinstance(storage, dict):
        return False, "stand_inspect.storage_files missing"
    files = seed_manifest.get("files") or []
    if not files:
        return False, "seed_manifest.files empty"
    changed: list[str] = []
    missing: list[str] = []
    for entry in files:
        cpath = entry.get("container_path")
        expected_sha = entry.get("sha256")
        if not cpath or not expected_sha:
            missing.append(str(cpath or "unnamed"))
            continue
        actual = storage.get(cpath)
        if not isinstance(actual, dict):
            missing.append(cpath)
            continue
        if actual.get("sha256") != expected_sha:
            changed.append(cpath)
    if missing or changed:
        return False, f"missing={missing} changed={changed}"
    return True, f"{len(files)} seeded files SHA-256 unchanged"


def _with_archived_db_copy(archive_dir: Path | None, fn) -> tuple[bool, Any]:
    if not archive_dir or not archive_dir.is_dir():
        return False, "archive dir missing"
    candidates = sorted(archive_dir.rglob("*.db"))
    if not candidates:
        return False, "no archived sqlite db"
    db_path = candidates[0]
    try:
        with tempfile.TemporaryDirectory(prefix="oracle-db-") as tmp:
            tmp_db = Path(tmp) / db_path.name
            shutil.copy2(db_path, tmp_db)
            for suffix in ("-wal", "-shm", "-journal"):
                sibling = Path(f"{db_path}{suffix}")
                if sibling.is_file():
                    shutil.copy2(sibling, Path(f"{tmp_db}{suffix}"))
            conn = sqlite3.connect(str(tmp_db))
            try:
                return True, fn(conn, db_path.name)
            finally:
                conn.close()
    except (OSError, sqlite3.Error) as exc:
        return False, f"sqlite read error: {type(exc).__name__}"


def extract_archived_db_errors(archive_dir: Path | None) -> list[dict[str, Any]]:
    def _read_errors(conn: sqlite3.Connection, _name: str) -> list[dict[str, Any]]:
        cur = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='message'")
        if cur.fetchone() is None:
            return []
        errors: list[dict[str, Any]] = []
        for (raw_data,) in conn.execute("SELECT data FROM message"):
            if not isinstance(raw_data, str):
                continue
            obj = parse_json_safe(raw_data)
            if not isinstance(obj, dict):
                continue
            err = obj.get("error")
            if not isinstance(err, dict):
                continue
            data = err.get("data") if isinstance(err.get("data"), dict) else {}
            errors.append({
                "name": str(err.get("name") or ""),
                "message": str(data.get("message") or ""),
                "status_code": data.get("statusCode"),
                "raw": json.dumps(err, ensure_ascii=False),
            })
        return errors

    ok, result = _with_archived_db_copy(archive_dir, _read_errors)
    return result if ok and isinstance(result, list) else []


def inspect_archived_db(archive_dir: Path | None) -> tuple[bool, str]:
    def _inspect(conn: sqlite3.Connection, db_name: str) -> tuple[bool, str]:
        cur = conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        tables = sorted(row[0] for row in cur.fetchall())
        if not tables:
            return False, "archived db has no tables"
        has_session = "session" in tables or "part" in tables or "message" in tables
        return has_session, f"db={db_name} tables={len(tables)} session_tables={has_session}"

    ok, result = _with_archived_db_copy(archive_dir, _inspect)
    if not ok:
        return False, str(result)
    return result


def read_xlsx_rows(xlsx_path: Path) -> list[list[Any]]:
    """Read first worksheet of an XLSX file via openpyxl or pure-stdlib OOXML fallback."""
    try:
        import openpyxl  # type: ignore
        wb = openpyxl.load_workbook(xlsx_path, data_only=True, read_only=True)
        try:
            ws = wb.worksheets[0]
            return [list(row) for row in ws.iter_rows(values_only=True)]
        finally:
            wb.close()
    except ImportError:
        return read_xlsx_rows_stdlib(xlsx_path)


def read_xlsx_rows_stdlib(xlsx_path: Path) -> list[list[Any]]:
    ns_main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    ns = {"m": ns_main}
    with zipfile.ZipFile(xlsx_path, "r") as zf:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                parts = [t.text or "" for t in si.iter(f"{{{ns_main}}}t")]
                shared.append("".join(parts))
        sheet_names = sorted(
            name for name in zf.namelist()
            if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name)
        )
        if not sheet_names:
            raise ValueError("xlsx has no worksheets")
        root = ET.fromstring(zf.read(sheet_names[0]))
        rows: list[list[Any]] = []
        for row_el in root.findall(".//m:sheetData/m:row", ns):
            row_map: dict[int, Any] = {}
            max_col = -1
            for cell in row_el.findall("m:c", ns):
                ref = cell.attrib.get("r", "")
                col_idx = _col_index(ref) if ref else max_col + 1
                max_col = max(max_col, col_idx)
                ctype = cell.attrib.get("t", "")
                v_el = cell.find("m:v", ns)
                is_el = cell.find("m:is", ns)
                if ctype == "s" and v_el is not None and v_el.text is not None:
                    row_map[col_idx] = shared[int(v_el.text)]
                elif ctype == "inlineStr" and is_el is not None:
                    row_map[col_idx] = "".join(t.text or "" for t in is_el.iter(f"{{{ns_main}}}t"))
                elif ctype == "b" and v_el is not None and v_el.text is not None:
                    row_map[col_idx] = v_el.text == "1"
                elif v_el is not None and v_el.text is not None:
                    txt = v_el.text
                    try:
                        row_map[col_idx] = int(txt) if re.fullmatch(r"-?\d+", txt) else float(txt)
                    except ValueError:
                        row_map[col_idx] = txt
                else:
                    row_map[col_idx] = None
            rows.append([row_map.get(i) for i in range(max_col + 1)])
        return rows


def _col_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    acc = 0
    for ch in letters:
        acc = acc * 26 + (ord(ch) - ord("A") + 1)
    return max(acc - 1, 0)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_csv_rows(csv_path: Path, delimiter: str = ";") -> list[dict[str, str]]:
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh, delimiter=delimiter))


def load_optional_json(path: Path | None) -> dict[str, Any] | None:
    if path is None or not path.is_file():
        return None
    parsed = parse_json_safe(path.read_text(encoding="utf-8", errors="replace"))
    return parsed if isinstance(parsed, dict) else None


SECRET_KEY_RE = re.compile(r"(?:password|token|secret|api_key|apikey)", re.IGNORECASE)


def load_literal_secrets(secrets_file: Path | None) -> list[str]:
    if secrets_file is None or not secrets_file.is_file():
        return []
    parsed = parse_json_safe(secrets_file.read_text(encoding="utf-8", errors="replace"))
    if isinstance(parsed, list):
        return [str(x) for x in parsed if isinstance(x, str) and len(x) >= 6]
    if isinstance(parsed, dict):
        return [
            str(v)
            for k, v in parsed.items()
            if SECRET_KEY_RE.search(str(k)) and isinstance(v, str) and len(v) >= 6
        ]
    return []


def build_verdict(
    *,
    task_id: str,
    exit_code: int,
    checks: list[dict[str, Any]],
    provider_errors: list[str],
    save_count: int,
    lgp_unchanged: bool,
) -> dict[str, Any]:
    failures = [f"{c['id']}: {c['detail']}" for c in checks if not c["passed"]]
    verdict = "PASS" if not failures else "FAIL"
    return {
        "task_id": task_id,
        "verdict": verdict,
        "exit_code": exit_code,
        "checks": checks,
        "failures": failures,
        "provider_errors": provider_errors,
        "save_count": save_count,
        "lgp_unchanged": lgp_unchanged,
    }


def make_check(check_id: str, passed: bool, detail: str) -> dict[str, Any]:
    return {"id": check_id, "passed": bool(passed), "detail": detail}


def parse_oracle_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Independent oracle for Studio smoke-eval task")
    parser.add_argument("--events", type=Path, required=True)
    parser.add_argument("--stderr", type=Path)
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--stand-inspect", type=Path)
    parser.add_argument("--seed-manifest", type=Path)
    parser.add_argument("--exit-code", type=int, required=True)
    parser.add_argument("--secrets-file", type=Path)
    parser.add_argument("--output", type=Path)
    return parser.parse_args(argv)


def write_oracle_report(report: dict[str, Any], output: Path | None) -> int:
    rendered = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(rendered, encoding="utf-8")
    print(rendered, end="")
    return 0 if report["verdict"] == "PASS" else 1


SMOKE_ACTION_KEYS = {
    "dock_scenario_notes": "scenario.notes",
    "dock_visualizer_data_quality": "visualizer.data_quality",
    "dock_connection_sqlite": "connection.sqlite",
    "dock_connection_sqlite_manage": "connection.sqlite.manage",
    "dock_connection_selection": "connection.selection",
    "dock_connection_manage": "connection.manage",
}


def smoke_receipt_matches_call(call):
    receipt = call.get("receipt")
    action_key = SMOKE_ACTION_KEYS.get(call["short_tool"])
    operation_id = call["input"].get("operation_id")
    return (
        isinstance(receipt, dict) and isinstance(receipt.get("output"), dict)
        and action_key is not None and receipt.get("action_key") == action_key
        and isinstance(operation_id, str) and bool(operation_id) and receipt.get("operation_id") == operation_id
    )


def prepared_smoke_outputs(events, package_path, *tools, require_action=True):
    """Yield successful, unsaved operation readbacks in the seeded scenario."""
    scope = None
    for call in events["tool_calls"]:
        name = call["short_tool"]
        if name == "dock_prepare" and call["status"] == "completed":
            receipt = call["receipt"] or {}
            if receipt.get("prepared") is not True:
                continue
            workspace = receipt.get("workspace") or {}
            package = workspace.get("package_ref") or {}
            workflow = workspace.get("workflow_ref") or {}
            ids = workspace.get("document_id"), workflow.get("workflow_id")
            scope = ids if (workspace.get("status") == "READY" and workspace.get("target_verified") is True
                            and package.get("path") == package_path
                            and all(isinstance(value, str) and value for value in ids)) else None
        if (scope is None or name not in tools or not receipt_succeeded(call)
                or not smoke_receipt_matches_call(call)):
            continue
        out = call["receipt"]["output"]
        inputs = call["input"]
        action = inputs.get("action")
        if (
            scope == (inputs.get("document_id"), inputs.get("workflow_id"))
            and scope == (out.get("document_id"), out.get("workflow_id"))
            and out.get("package_saved") is False
            and isinstance(action, str) and action
            and (out.get("action") == action or not require_action and "action" not in out)
        ):
            yield name, inputs, out


def evaluate_smoke_case(
    task_id, fixtures, package, check_case, *, events_path, stderr_path, archive_dir,
    stand_inspect_path, seed_manifest_path, exit_code, secrets_file=None,
):
    """Evaluate the task contract after validating independent stand evidence."""
    events = parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    manifest = load_optional_json(seed_manifest_path)
    inspect = load_optional_json(stand_inspect_path)
    records = (manifest or {}).get("files")
    fixture_hashes = {item.name: sha256_file(item) for item in fixtures.iterdir() if item.is_file()}
    valid_records = (
        isinstance(records, list) and len(records) == len(fixture_hashes)
        and all(isinstance(row, dict) and isinstance(row.get("name"), str)
                and isinstance(row.get("studio_path"), str) and row["studio_path"].startswith("/")
                and row["studio_path"].rsplit("/", 1)[-1] == row["name"]
                and row.get("container_path") == "/workdir/UserStorage" + row["studio_path"]
                for row in records)
        and {row["name"]: row.get("sha256") for row in records} == fixture_hashes
        and manifest.get("task_id") == task_id
    )
    has_storage = isinstance((inspect or {}).get("storage_files"), dict)
    seed_ok = valid_records and has_storage
    unchanged, _ = verify_seed_files_unchanged(inspect, manifest) if seed_ok else (False, "")
    provider = detect_provider_errors(events, stderr, archive_dir)
    ipc_timeouts = detect_ipc_timeouts(events, stderr)
    save_count = count_save_calls(events)
    leaks = detect_secret_leaks([events["raw_text"], stderr], load_literal_secrets(secrets_file))
    checks = [
        make_check("attempt-evidence", events_path.is_file() and seed_ok, "CLI events and fixture seed/inspect"),
        make_check("provider-ok", not provider and not ipc_timeouts, "Provider and Studio transport"),
        make_check("exit-code-zero", exit_code == 0, f"exit_code={exit_code}"),
        make_check("no-save", unchanged and save_count == 0, "No save calls and seeded file hashes match"),
        make_check("no-secret-leaks", not leaks, "Attempt secret scan"),
    ]
    if seed_ok and events_path.is_file() and not provider and not ipc_timeouts:
        package_path = next(row["studio_path"] for row in records if row["name"] == package)
        checks.extend(check_case(events, package_path))
    report = build_verdict(
        task_id=task_id, exit_code=exit_code, checks=checks, provider_errors=provider,
        save_count=save_count, lgp_unchanged=unchanged,
    )
    if not seed_ok or not events_path.is_file() or provider or ipc_timeouts:
        report["verdict"] = "ERROR"
    return report


def run_smoke_oracle(evaluate):
    args = vars(parse_oracle_args())
    output = args.pop("output")
    paths = {
        "events": "events_path", "stderr": "stderr_path", "archive": "archive_dir",
        "stand_inspect": "stand_inspect_path", "seed_manifest": "seed_manifest_path",
    }
    report = evaluate(**{paths.get(key, key): value for key, value in args.items()})
    code = write_oracle_report(report, output)
    return 2 if report["verdict"] == "ERROR" else code

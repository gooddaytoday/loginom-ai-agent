#!/usr/bin/env python3
"""Independent oracle for s04-table-layout."""

from __future__ import annotations

from collections import Counter
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s04-table-layout"
FIXTURE_CSV = Path(__file__).resolve().parent / "fixtures" / "sales_sample.csv"


def _to_float(val: object) -> float:
    return float(str(val).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))


def _cell_text(cell: object) -> str:
    if isinstance(cell, float) and cell.is_integer():
        return str(int(cell))
    return str(cell).strip()


def _find_exported_xlsx(archive_dir: Path | None) -> Path | None:
    if not archive_dir or not archive_dir.is_dir():
        return None
    matches = sorted(archive_dir.rglob("*.xlsx"))
    return matches[0] if matches else None


def _check_xlsx(xlsx_path: Path | None, csv_path: Path) -> tuple[bool, str]:
    if xlsx_path is None:
        return False, "exported xlsx missing in archive"
    if not csv_path.is_file():
        return False, f"fixture csv missing: {csv_path.name}"
    expected = oc.load_csv_rows(csv_path, delimiter=",")
    if not expected:
        return False, "fixture CSV has no data rows"
    try:
        rows = oc.read_xlsx_rows(xlsx_path)
    except Exception as exc:
        return False, f"xlsx read error: {type(exc).__name__}"
    if len(rows) < 2:
        return False, f"xlsx too short: rows={len(rows)}"
    header = [str(cell or "").strip().casefold() for cell in rows[0]]
    expected_header = [name.casefold() for name in expected[0]]
    if sorted(header) != sorted(expected_header):
        return False, f"xlsx headers do not match fixture CSV: {header}"
    columns = {name: header.index(name.casefold()) for name in expected[0]}
    data_rows = [row for row in rows[1:] if any(cell is not None and str(cell).strip() != "" for cell in row)]
    if len(data_rows) != len(expected):
        return False, f"row_count mismatch: got={len(data_rows)} expected={len(expected)}"
    try:
        actual_amounts = [_to_float(row[columns["Amount"]]) for row in data_rows]
        actual_values = Counter(
            tuple(f"{amount:.2f}" if name == "Amount" else _cell_text(row[index]) for name, index in columns.items())
            for row, amount in zip(data_rows, actual_amounts)
        )
    except (IndexError, ValueError):
        return False, "xlsx has missing cells or a non-numeric Amount"
    if any(a < b - 1e-6 for a, b in zip(actual_amounts, actual_amounts[1:])):
        return False, "xlsx Amount column is not sorted descending"
    expected_values = Counter(
        tuple(f"{_to_float(row[name]):.2f}" if name == "Amount" else row[name].strip() for name in columns)
        for row in expected
    )
    if actual_values != expected_values:
        return False, "xlsx row values do not match fixture CSV"
    return True, f"file={xlsx_path.name} rows={len(data_rows)} total={sum(actual_amounts):.2f} desc=True"


def evaluate(
    *,
    events_path: Path,
    stderr_path: Path | None,
    archive_dir: Path | None,
    stand_inspect_path: Path | None,
    seed_manifest_path: Path | None,
    exit_code: int,
    secrets_file: Path | None = None,
    csv_path: Path = FIXTURE_CSV,
) -> dict:
    events = oc.parse_events_file(events_path)
    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    stand_inspect = oc.load_optional_json(stand_inspect_path)
    seed_manifest = oc.load_optional_json(seed_manifest_path)
    secrets = oc.load_literal_secrets(secrets_file)

    provider_errors = oc.detect_provider_errors(events, stderr_text, archive_dir=archive_dir)
    ipc_timeouts = oc.detect_ipc_timeouts(events, stderr_text)
    save_count = oc.count_save_calls(events)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(stand_inspect, seed_manifest)
    db_ok, db_detail = oc.inspect_archived_db(archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr_text, events["final_text"]], secrets)

    hallucinated = oc.find_tool_calls(events, "dock_action_inspect")
    detail_receipts = (
        oc.extract_receipt_payload(call["receipt"])
        for call in oc.find_tool_calls(events, "dock_visualizer_table_detail")
        if oc.receipt_succeeded(call)
    )
    detail_open = any(
        result.get("open") and isinstance(result.get("rows"), list) and result["rows"]
        for result in detail_receipts
    )
    xlsx_ok, xlsx_detail = _check_xlsx(_find_exported_xlsx(archive_dir), csv_path)

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_ipc_timeouts", not ipc_timeouts, f"ipc_timeouts={ipc_timeouts}"),
        oc.make_check("no_dock_action_inspect", not hallucinated, f"hallucinated_calls={len(hallucinated)}"),
        oc.make_check("detail_panel_checked", detail_open, f"open_detail_with_rows={detail_open}"),
        oc.make_check("xlsx_matches_oracle", xlsx_ok, xlsx_detail),
        oc.make_check("save_count_zero", save_count == 0, f"save_count={save_count}"),
        oc.make_check("lgp_unchanged", lgp_ok, lgp_detail),
        oc.make_check("archived_db", db_ok, db_detail),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(
        task_id=TASK_ID,
        exit_code=exit_code,
        checks=checks,
        provider_errors=provider_errors,
        save_count=save_count,
        lgp_unchanged=lgp_ok,
    )


def main(argv: list[str] | None = None) -> int:
    args = oc.parse_oracle_args(argv)
    report = evaluate(
        events_path=args.events,
        stderr_path=args.stderr,
        archive_dir=args.archive,
        stand_inspect_path=args.stand_inspect,
        seed_manifest_path=args.seed_manifest,
        exit_code=args.exit_code,
        secrets_file=args.secrets_file,
    )
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())

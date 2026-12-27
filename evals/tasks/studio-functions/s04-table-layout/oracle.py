#!/usr/bin/env python3
"""Independent oracle for s04-table-layout."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s04-table-layout"
FIXTURE_CSV = Path(__file__).resolve().parent / "fixtures" / "sales_sample.csv"


def _to_float(val: object) -> float:
    return float(str(val).strip().replace(" ", "").replace("\u00a0", "").replace(",", "."))


def _compute_csv_expected(csv_path: Path) -> dict:
    rows = oc.load_csv_rows(csv_path, delimiter=",")
    amounts = sorted((_to_float(row["Amount"]) for row in rows), reverse=True)
    return {
        "row_count": len(rows),
        "top10_amounts": amounts[:10],
        "total_amount": sum(amounts),
    }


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
    expected = _compute_csv_expected(csv_path)
    try:
        rows = oc.read_xlsx_rows(xlsx_path)
    except Exception as exc:
        return False, f"xlsx read error: {type(exc).__name__}"
    if len(rows) < 2:
        return False, f"xlsx too short: rows={len(rows)}"
    header = [str(cell or "").strip() for cell in rows[0]]
    amount_col = next((i for i, name in enumerate(header) if name.lower() == "amount"), None)
    if amount_col is None:
        return False, f"Amount column missing in header={header}"
    data_rows = [row for row in rows[1:] if any(cell is not None and str(cell).strip() != "" for cell in row)]
    if len(data_rows) != expected["row_count"]:
        return False, f"row_count mismatch: got={len(data_rows)} expected={expected['row_count']}"
    try:
        actual_amounts = [_to_float(row[amount_col]) for row in data_rows]
    except (IndexError, ValueError):
        return False, "non-numeric Amount cell in xlsx"
    is_desc = all(actual_amounts[i] >= actual_amounts[i + 1] - 1e-6 for i in range(len(actual_amounts) - 1))
    if not is_desc:
        return False, "xlsx Amount column is not sorted descending"
    top10_ok = all(abs(a - e) <= 0.01 for a, e in zip(actual_amounts[:10], expected["top10_amounts"]))
    if not top10_ok:
        return False, f"top10 mismatch: got={actual_amounts[:3]} expected={expected['top10_amounts'][:3]}"
    total_actual = sum(actual_amounts)
    if abs(total_actual - expected["total_amount"]) > 0.05:
        return False, f"total_amount mismatch: got={total_actual:.2f} expected={expected['total_amount']:.2f}"
    return True, f"file={xlsx_path.name} rows={len(data_rows)} total={total_actual:.2f} desc=True"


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
    detail_calls = [c for c in oc.find_tool_calls(events, "dock_visualizer_table_detail") if oc.receipt_succeeded(c)]
    xlsx_ok, xlsx_detail = _check_xlsx(_find_exported_xlsx(archive_dir), csv_path)

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_ipc_timeouts", not ipc_timeouts, f"ipc_timeouts={ipc_timeouts}"),
        oc.make_check("no_dock_action_inspect", not hallucinated, f"hallucinated_calls={len(hallucinated)}"),
        oc.make_check("detail_panel_checked", bool(detail_calls), f"detail_calls={len(detail_calls)}"),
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

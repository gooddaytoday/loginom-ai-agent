#!/usr/bin/env python3
"""Independent oracle for s02-variables."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s02-variables"
EXPECTED_TAX_RATE = 0.22
EXPECTED_REGION = "Север"


def _numeric_close(val: object, expected: float, tol: float = 1e-6) -> bool:
    if isinstance(val, dict) and "value" in val:
        val = val["value"]
    if isinstance(val, bool) or val is None:
        return False
    try:
        return abs(float(str(val).replace(",", ".")) - expected) <= tol
    except (TypeError, ValueError):
        return False


def _extract_region_value(output: dict) -> str | None:
    variables = output.get("variables")
    if not isinstance(variables, list):
        return None
    for row in variables:
        if not isinstance(row, dict) or str(row.get("name") or "").lower() != "region":
            continue
        cell = row.get("cell")
        if isinstance(cell, dict) and cell.get("is_null") is False:
            value = cell.get("value")
            return value if isinstance(value, str) else None
    return None


def evaluate(
    *,
    events_path: Path,
    stderr_path: Path | None,
    archive_dir: Path | None,
    stand_inspect_path: Path | None,
    seed_manifest_path: Path | None,
    exit_code: int,
    secrets_file: Path | None = None,
) -> dict:
    events = oc.parse_events_file(events_path)
    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    stand_inspect = oc.load_optional_json(stand_inspect_path)
    seed_manifest = oc.load_optional_json(seed_manifest_path)
    secrets = oc.load_literal_secrets(secrets_file)

    provider_errors = oc.detect_provider_errors(events, stderr_text, archive_dir=archive_dir)
    unsaved_fail = oc.detect_unsaved_changes_failure(events, stderr_text, exit_code)
    save_count = oc.count_save_calls(events)
    lgp_ok, lgp_detail = oc.verify_seed_files_unchanged(stand_inspect, seed_manifest)
    db_ok, db_detail = oc.inspect_archived_db(archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr_text, events["final_text"]], secrets)

    list_calls = [c for c in oc.find_tool_calls(events, "dock_package_variable_list") if oc.receipt_succeeded(c)]
    listed_docs = set()
    for call in list_calls:
        out = oc.extract_receipt_payload(call["receipt"])
        rows = out.get("rows", out.get("variables"))
        document_id = out.get("document_id")
        if not isinstance(rows, list) or not isinstance(document_id, str) or not document_id:
            continue
        names = {row["name"].casefold() for row in rows if isinstance(row, dict) and isinstance(row.get("name"), str)}
        if {"taxrate", "region"} <= names:
            listed_docs.add(document_id)

    update_calls = [c for c in oc.find_tool_calls(events, "dock_package_variable_update") if oc.receipt_succeeded(c)]
    updated_docs = set()
    for call in update_calls:
        inp = call["input"]
        out = oc.extract_receipt_payload(call.get("receipt"))
        document_id = out.get("document_id")
        if (
            document_id in listed_docs
            and str(inp.get("name") or "").casefold() == "taxrate"
            and str(out.get("name") or "").casefold() == "taxrate"
            and _numeric_close(out.get("value"), EXPECTED_TAX_RATE)
        ):
            updated_docs.add(document_id)

    read_calls = [c for c in oc.find_tool_calls(events, "dock_scenario_variable_read") if oc.receipt_succeeded(c)]
    read_ok = False
    read_detail = f"calls={len(read_calls)}"
    for call in read_calls:
        out = oc.extract_receipt_payload(call.get("receipt"))
        val = _extract_region_value(out)
        if val == EXPECTED_REGION and out.get("document_id") in updated_docs:
            read_ok = True
            read_detail = f"Region={val}"
            break

    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_unsaved_changes_fail", not unsaved_fail, f"unsaved_changes_fail={unsaved_fail}"),
        oc.make_check("variable_list", bool(listed_docs), f"list_calls={len(list_calls)}"),
        oc.make_check("variable_update_taxrate", bool(updated_docs), f"update_calls={len(update_calls)} expected={EXPECTED_TAX_RATE}"),
        oc.make_check("scenario_variable_region", read_ok, read_detail),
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

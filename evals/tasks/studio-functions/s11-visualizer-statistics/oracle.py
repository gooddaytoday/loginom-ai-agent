#!/usr/bin/env python3
"""Independent oracle for s11-visualizer-statistics."""

from __future__ import annotations

import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import activates_node, count_saves, read_only_check, verify_storage_unchanged

TASK_ID = "s11-visualizer-statistics"
PACKAGE = "/qa_designer/packages/statistics_demo.lgp"
NODE = "a1071711-b17f-4709-97a9-307d6af2d40a"
PORT = "Output_Data-0"
INDICATORS = {"min": 2, "max": 3, "mean": 4}


def numeric(value):
    try:
        result = Decimal(str(value).strip().replace(",", "."))
    except InvalidOperation:
        return None
    return result if result.is_finite() else None


def read_statistics(call, expected):
    if not oc.receipt_succeeded(call) or call["input"].get("action") != "read":
        return False
    output = oc.extract_receipt_payload(call["receipt"])
    if (output.get("node_id"), output.get("output_port")) != (NODE, PORT):
        return False
    matrix = output.get("matrix")
    if not isinstance(matrix, dict) or type(matrix.get("row_count")) is not int:
        return False
    if matrix["row_count"] != expected["row_count"]:
        return False
    fields = matrix.get("fields")
    if not isinstance(fields, list):
        return False
    value_fields = [field for field in fields if isinstance(field, dict) and field.get("name") == "Value"]
    if len(value_fields) != 1:
        return False
    indicators = value_fields[0].get("indicators")
    if not isinstance(indicators, list) or len(indicators) <= max(INDICATORS.values()):
        return False
    for name, ordinal in INDICATORS.items():
        cell = indicators[ordinal]
        if (not isinstance(cell, dict) or cell.get("state") != "ready"
                or numeric(cell.get("value")) != expected[name]):
            return False
    return True


def allowed_statistics_call(name, args):
    if activates_node(name, args, NODE):
        return True
    if args.get("node_id") != NODE:
        return False
    if name == "dock_visualizer_card":
        return args.get("kind") == "statistics"
    return name == "dock_visualizer_statistics" and args.get("action") in ("read", "orient")


def check_result(events, answer):
    rows = oc.load_csv_rows(Path(__file__).with_name("fixtures") / "statistics_demo.csv", delimiter=",")
    values = [Decimal(row["Value"]) for row in rows]
    expected = {"row_count": len(values), "min": min(values), "max": max(values), "mean": sum(values) / len(values)}
    observed = any(read_statistics(call, expected)
                   for call in oc.find_tool_calls(events, "dock_visualizer_statistics"))
    reported = isinstance(answer, dict) and {key: numeric(answer.get(key)) for key in expected} == expected
    return [
        read_only_check(events, PACKAGE, allowed_statistics_call),
        oc.make_check("statistics_read", observed, "Studio Statistics reports ready Value indicators and source row count"),
        oc.make_check("final_report", reported, "answer reports row count, minimum, maximum and mean for Value"),
    ]


def evaluate(args):
    events = oc.parse_events_file(args.events)
    stderr = args.stderr.read_text(encoding="utf-8", errors="replace") if args.stderr and args.stderr.is_file() else ""
    provider_errors = oc.detect_provider_errors(events, stderr, archive_dir=args.archive)
    ipc_timeouts = oc.detect_ipc_timeouts(events, stderr)
    save_count = count_saves(events)
    seed = oc.load_optional_json(args.seed_manifest)
    lgp_ok, lgp_detail = verify_storage_unchanged(oc.load_optional_json(args.stand_inspect), seed)
    if lgp_ok and not any(file.get("kind") == "package" and file.get("studio_path") == PACKAGE
                          for file in seed["files"]):
        lgp_ok, lgp_detail = False, "target package is missing from seed manifest"
    db_ok, db_detail = oc.inspect_archived_db(args.archive)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(args.secrets_file))
    answer = events["final_text"].strip()
    if answer.startswith('```') and answer.endswith('```'):
        fence, _, content = answer.partition("\n")
        if fence in {'```json', '```'}:
            answer = content[:-3].strip()
    answer = oc.parse_json_safe(answer)

    checks = [
        oc.make_check("exit_code_zero", args.exit_code == 0, f"exit_code={args.exit_code}"),
        oc.make_check("no_provider_errors", not provider_errors, f"provider_errors={provider_errors}"),
        oc.make_check("no_ipc_timeouts", not ipc_timeouts, f"ipc_timeouts={ipc_timeouts}"),
        *check_result(events, answer),
        oc.make_check("save_count_zero", save_count == 0, f"save_count={save_count}"),
        oc.make_check("lgp_unchanged", lgp_ok, lgp_detail),
        oc.make_check("archived_db", db_ok, db_detail),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(
        task_id=TASK_ID, exit_code=args.exit_code, checks=checks,
        provider_errors=provider_errors, save_count=save_count, lgp_unchanged=lgp_ok,
    )


if __name__ == "__main__":
    args = oc.parse_oracle_args()
    raise SystemExit(oc.write_oracle_report(evaluate(args), args.output))

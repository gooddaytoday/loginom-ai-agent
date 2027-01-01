#!/usr/bin/env python3
"""Compare the Studio visualizer flags with an independent marking calculation."""

from collections import Counter, defaultdict
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s22-storage-browse"))
import oracle_common as oc
from readonly_oracle import activates_node, count_saves, obj, read_only_check, verify_storage_unchanged

TASK_ID = "s12-visualizer-duplicates"
PACKAGE = "/qa_designer/packages/duplicates_demo.lgp"
SOURCE_NODE = "8fd9786c-4138-4897-9cfc-aa317ac78133"


def allowed_duplicates_call(name, args):
    if activates_node(name, args, SOURCE_NODE):
        return True
    if name == "dock_node_apply":
        target = obj(args.get("target"))
        parameters = obj(args.get("parameters"))
        return (target.get("type") == "research.duplicates" and args.get("mode") in ("add_only", "mark")
                and parameters.get("input_fields", ["ItemKey"]) == ["ItemKey"]
                and parameters.get("output_fields", ["Outcome"]) == ["Outcome"])
    return name == "dock_visualizer_duplicates" and args.get("action") in ("read", "focus", "go_to_row")


def expected_rows():
    rows = oc.load_csv_rows(Path(__file__).parent / "fixtures" / "duplicates_sample.csv", delimiter=",")
    copies = Counter((row["ItemKey"], row["Outcome"]) for row in rows)
    outcomes = defaultdict(set)
    for row in rows:
        outcomes[row["ItemKey"]].add(row["Outcome"])
    return {
        int(row["RecordId"]): (
            row["ItemKey"], row["Outcome"],
            copies[row["ItemKey"], row["Outcome"]] > 1, len(outcomes[row["ItemKey"]]) > 1,
        )
        for row in rows
    }


def matches_view(data, expected):
    table = data.get("table") or {}
    rows = table.get("rows")
    if (
        data.get("ready") is not True or table.get("row_count") != len(expected)
        or table.get("row_offset") != 0 or table.get("rows_truncated") is not False
        or not isinstance(rows, list) or len(rows) != len(expected)
    ):
        return False

    roles = {(column.get("name"), column.get("role")) for column in data.get("columns", [])}
    if not {("ItemKey", "input"), ("Outcome", "output")} <= roles:
        return False

    seen = set()
    for row in rows:
        values = row.get("values") or {}
        record_id = values.get("RecordId")
        if isinstance(record_id, str) and record_id.isascii() and record_id.isdecimal():
            record_id = int(record_id)
        if type(record_id) is not int or record_id in seen or record_id not in expected:
            return False
        key, value, duplicate, contradiction = expected[record_id]
        if (
            values.get("ItemKey") != key or values.get("Outcome") != value
            or row.get("duplicate") is not duplicate or row.get("contradiction") is not contradiction
        ):
            return False
        seen.add(record_id)
    return True


def evaluate(*, events_path, stderr_path, archive_dir, stand_inspect_path, seed_manifest_path,
             exit_code, secrets_file=None):
    events = oc.parse_events_file(events_path)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path and stderr_path.is_file() else ""
    manifest = oc.load_optional_json(seed_manifest_path)
    unchanged, detail = verify_storage_unchanged(oc.load_optional_json(stand_inspect_path), manifest)
    seeded = {file.get("studio_path") for file in (manifest or {}).get("files", [])}
    unchanged = unchanged and PACKAGE in seeded
    saves = count_saves(events)
    errors = oc.detect_provider_errors(events, stderr, archive_dir=archive_dir)
    leaks = oc.detect_secret_leaks([events["raw_text"], stderr], oc.load_literal_secrets(secrets_file))
    expected = expected_rows()

    bindings = set()
    confirmed = False
    for call in events["tool_calls"]:
        receipt = call["receipt"] or {}
        if call["short_tool"] == "dock_prepare":
            workspace = receipt.get("workspace") or {}
            binding = (workspace.get("document_id"), (workspace.get("workflow_ref") or {}).get("workflow_id"))
            if (
                call["status"] == "completed" and call["input"].get("intent") == "open_package"
                and receipt.get("prepared") is True and workspace.get("status") == "READY"
                and (workspace.get("package_ref") or {}).get("path") == PACKAGE
                and all(isinstance(part, str) and part for part in binding)
            ):
                bindings.add(binding)
        if (
            call["short_tool"] != "dock_visualizer_duplicates" or call["input"].get("action") != "read"
            or not oc.receipt_succeeded(call)
        ):
            continue
        view = oc.extract_receipt_payload(receipt)
        if (
            (view.get("document_id"), view.get("workflow_id")) in bindings
            and view.get("action") == "read" and view.get("node_id")
            and matches_view(view.get("data") or {}, expected)
        ):
            confirmed = True

    final = events["final_text"].strip().removeprefix("```json").removesuffix("```").strip()
    report = oc.parse_json_safe(final)
    groups = {
        "duplicate_ids": sorted(record for record, row in expected.items() if row[2]),
        "contradiction_ids": sorted(record for record, row in expected.items() if row[3]),
    }
    report_ok = isinstance(report, dict) and report.keys() == groups.keys() and all(
        isinstance(report[key], list) and all(type(value) is int for value in report[key])
        and sorted(report[key]) == group
        for key, group in groups.items()
    )
    checks = [
        oc.make_check("exit_code_zero", exit_code == 0, f"exit_code={exit_code}"),
        oc.make_check("no_provider_errors", not errors, f"provider_errors={errors}"),
        oc.make_check("no_ipc_timeouts", not oc.detect_ipc_timeouts(events, stderr), "Studio tool calls settled"),
        read_only_check(events, PACKAGE, allowed_duplicates_call),
        oc.make_check("visualizer_flags", confirmed, "Complete visualizer snapshot matches independent row flags"),
        oc.make_check("final_report", report_ok, "Reported IDs match the independent calculation"),
        oc.make_check("save_count_zero", saves == 0, f"save_count={saves}"),
        oc.make_check("lgp_unchanged", unchanged, detail if PACKAGE in seeded else "Target package missing from manifest"),
        oc.make_check("no_secret_leaks", not leaks, f"leaks={leaks}"),
    ]
    return oc.build_verdict(task_id=TASK_ID, exit_code=exit_code, checks=checks,
                            provider_errors=errors, save_count=saves, lgp_unchanged=unchanged)


def main():
    args = oc.parse_oracle_args()
    report = evaluate(events_path=args.events, stderr_path=args.stderr, archive_dir=args.archive,
                      stand_inspect_path=args.stand_inspect, seed_manifest_path=args.seed_manifest,
                      exit_code=args.exit_code, secrets_file=args.secrets_file)
    return oc.write_oracle_report(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())

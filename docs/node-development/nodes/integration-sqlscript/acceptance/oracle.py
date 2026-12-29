#!/usr/bin/env python3
"""Compute Stage 0 expectations from synthetic inputs without a database."""

import argparse
import csv
import hashlib
import io
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
LEDGER_COLUMNS = [("Id", "integer"), ("Value", "string")]
KEY_COLUMNS = [("Key", "string"), ("Amount", "integer")]


def columns(fields):
    return [{"name": name, "label": name, "type": field_type} for name, field_type in fields]


def read_fixture(name, files):
    payload = (HERE / "data" / name).read_bytes()
    record = files[name]
    if len(payload) != record["bytes"] or hashlib.sha256(payload).hexdigest() != record["sha256"]:
        raise ValueError(f"{name}: fixture differs from manifest")
    return payload.decode("utf-8")


def read_csv(name, fields, files, null_marker):
    reader = csv.reader(io.StringIO(read_fixture(name, files), newline=""), strict=True)
    names = [name for name, _ in fields]
    if next(reader, None) != names or files[name]["columns"] != columns(fields):
        raise ValueError(f"{name}: unexpected columns or order")
    rows = []
    for row in reader:
        if len(row) != len(fields):
            raise ValueError(f"{name}: unexpected field count on line {reader.line_num}")
        values = [
            None if value == null_marker else int(value) if field_type == "integer" else value
            for value, (_, field_type) in zip(row, fields)
        ]
        rows.append(dict(zip(names, values)))
    if len(rows) != files[name]["rows"]:
        raise ValueError(f"{name}: unexpected row count")
    return rows


def ledger_rows(rows):
    ids = set()
    for row in rows:
        if set(row) != {"Id", "Value"} or type(row["Id"]) is not int or type(row["Value"]) is not str:
            raise ValueError("Ledger insert requires integer Id and text Value")
        if row["Id"] in ids:
            raise ValueError("Ledger insert requires unique Id")
        ids.add(row["Id"])
    return rows


def expected():
    manifest = json.loads((HERE.parent / "fixtures/manifest.json").read_bytes())
    files = manifest["files"]
    null_marker = manifest["format"]["null_marker"]
    commands = json.loads(read_fixture("commands.json", files))
    once = ledger_rows([commands["once_variables"]])
    split = ledger_rows(commands["split_commands"])
    source_rows = read_csv("ledger-rows.csv", LEDGER_COLUMNS, files, null_marker)
    # Dataset values take precedence over a same-named variable.
    bound_rows = ledger_rows([commands["row_variables"] | row for row in source_rows])
    empty_rows = read_csv("ledger-empty.csv", LEDGER_COLUMNS, files, null_marker)
    deferred_rows = read_csv("ledger.csv", LEDGER_COLUMNS, files, null_marker)

    commits = {
        "once": once,
        "rows": bound_rows,
        "empty_input": ledger_rows(empty_rows),
        "split": split,
    }
    upserts = read_csv("duplicate-keys.csv", KEY_COLUMNS, files, null_marker)
    final_keys = {}
    for row in upserts:
        if row["Key"] is None or row["Amount"] is None:
            raise ValueError("KeyAmounts upsert requires Key and Amount")
        final_keys[row["Key"]] = row

    return {
        "package_path": "{{PACKAGE_PATH}}",
        "component_id": "component.integration.SqlScript",
        "error_output": {
            "documented_column_roles": ["input_row_number", "completion_code", "message"],
            "studio_schema_status": "not_checked",
            "expected_rows_on_success": [],
        },
        "external_effects": {
            "kind": "postgresql_sql_script",
            "cold_execute_forbidden": True,
            "ledger": {
                "table": commands["ledger_table"],
                "columns": columns(LEDGER_COLUMNS),
                "order_by": "WriteSeq",
                "before": [],
                "cases": {
                    case: {"expected_write_count": len(rows), "after": rows}
                    for case, rows in commits.items()
                },
            },
            "duplicate_keys": {
                "table": commands["duplicate_table"],
                "columns": columns(KEY_COLUMNS),
                "order_by": "Key",
                "policy": "last_write_wins",
                "before": [],
                "expected_write_count": len(upserts),
                "ordered_writes": upserts,
                "after": [final_keys[key] for key in sorted(final_keys)],
            },
        },
        "deferred_not_null": {
            "input": "ledger.csv",
            "column": "Value",
            "input_row_positions_1_based": [
                index for index, row in enumerate(deferred_rows, 1) if row["Value"] is None
            ],
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare with the frozen expected JSON")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        frozen = json.dumps(expected(), ensure_ascii=False, indent=2) + "\n"
        if not args.check:
            print(frozen, end="")
            return
        if not args.expected.is_file():
            parser.exit(1, "ORACLE_INVALID: expected JSON is missing\n")
        if args.expected.read_bytes() != frozen.encode("utf-8"):
            parser.exit(1, "ORACLE_MISMATCH: expected JSON differs from the computed result\n")
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"ORACLE_INVALID: {error}\n")
    print("INTEGRATION_SQLSCRIPT_ORACLE_OK")


if __name__ == "__main__":
    main()

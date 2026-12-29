#!/usr/bin/env python3
"""Compute frozen PostgreSQL append expectations from synthetic CSV inputs."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
COLUMNS = [
    {"name": "Id", "label": "Id", "type": "integer", "sql_type": "integer", "nullable": False},
    {"name": "Label", "label": "Label", "type": "string", "sql_type": "text", "nullable": True},
    {"name": "Amount", "label": "Amount", "type": "integer", "sql_type": "integer", "nullable": False},
]
FIELD_ORDER = [column["name"] for column in COLUMNS]
SEED = HERE.parent / "fixtures/target-before.csv"


def int32(value):
    if not re.fullmatch(r"-?[0-9]+", value):
        raise ValueError(f"invalid integer field: {value!r}")
    number = int(value)
    if not -(2**31) <= number < 2**31:
        raise ValueError(f"integer outside PostgreSQL integer range: {value!r}")
    return number


def read_rows(path):
    rows = []
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != FIELD_ORDER:
            raise ValueError(f"{path.name}: expected CSV header {FIELD_ORDER}")
        for row in reader:
            if len(row) != len(FIELD_ORDER):
                raise ValueError(f"{path.name}:{reader.line_num}: unexpected field count")
            record_id, label, amount = row
            rows.append([int32(record_id), None if label == r"\N" else label, int32(amount)])
    return rows


def snapshot(rows):
    # The database audit uses this explicit order. Equal rows remain separate entries.
    ordered = sorted(rows, key=lambda row: (row[0], row[1] is not None, (row[1] or "").encode("utf-8"), row[2]))
    return {"row_count": len(ordered), "rows": ordered}


def compute():
    before = read_rows(SEED)
    effects = []
    for case in ("base", "duplicates"):
        source = f"data/{case}.csv"
        incoming = read_rows(HERE / source)
        effects.append({
            "destination": {"provider": "postgresql", "database": "fixture", "schema": "stage0_fixture", "table": "Target"},
            "operation": {"id": f"{case}-append-1", "node_type": "exports.database", "mode": "append", "input": source},
            "cold_execute_forbidden": True,
            "duplicate_policy": "preserve_all",
            "row_order": 'Id ASC, Label COLLATE "C" ASC NULLS FIRST, Amount ASC',
            "columns": COLUMNS,
            "before": snapshot(before),
            "after": snapshot(before + incoming),
            "expected_write_count": len(incoming),
        })
    return {"external_effects": effects}


def check_manifest():
    root = HERE.parent
    manifest = json.loads((root / "fixtures/manifest.json").read_text(encoding="utf-8"))
    paths = [*HERE.glob("data/*.csv"), SEED, root / "fixtures/target.sql"]
    if set(manifest["files"]) != {path.relative_to(root).as_posix() for path in paths} or manifest["columns"] != COLUMNS:
        raise ValueError("fixture manifest inventory or columns mismatch")
    for path in paths:
        relative = path.relative_to(root).as_posix()
        data = path.read_bytes()
        observed = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        if path.suffix == ".csv":
            with path.open(encoding="utf-8", newline="") as stream:
                observed["field_order"] = next(csv.reader(stream, strict=True), None)
        if observed != manifest["files"][relative]:
            raise ValueError(f"fixture manifest mismatch for {relative}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare regenerated canonical bytes and verify fixture hashes")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        frozen = (json.dumps(compute(), ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        if not args.check:
            sys.stdout.buffer.write(frozen)
            return 0
        check_manifest()
        if args.expected.read_bytes() != frozen:
            raise ValueError("expected.json differs from the computed external effects")
    except (OSError, ValueError, csv.Error) as error:
        print(f"EXPORTS_DATABASE_ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    print("EXPORTS_DATABASE_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

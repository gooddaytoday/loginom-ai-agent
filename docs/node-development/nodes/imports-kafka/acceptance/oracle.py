#!/usr/bin/env python3
"""Generate or check the normalized Kafka fixture expectations offline."""

import argparse
import csv
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
FIELDS = {"Id": "integer", "Partition": "integer", "Key": "string", "Payload": "string"}
LIMIT = 4
CASES = {"limited": "messages.csv", "empty": "empty.csv", "replacement": "replace.csv"}


def read_fixture(path):
    partitions = {0: [], 1: []}
    ids = set()
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != list(FIELDS):
            raise ValueError(f"{path.name}: wrong columns or header order")
        for line, row in enumerate(reader, 2):
            source_id, partition, key, payload = row
            source_id, partition = int(source_id), int(partition)
            if source_id <= 0 or source_id in ids or partition not in partitions:
                raise ValueError(f"{path.name}:{line}: invalid Id or Partition")
            ids.add(source_id)
            partitions[partition].append({
                "Id": source_id,
                "Partition": partition,
                "Key": None if key == r"\N" else key,
                "Payload": None if payload == r"\N" else payload,
            })
    return partitions


def expected_cases():
    cases = []
    for name, filename in CASES.items():
        partitions = read_fixture(HERE / "data" / filename)
        left, right = partitions.values()
        count = min(LIMIT, len(left) + len(right))
        # A capped read can interleave the partitions in any order.
        alternatives = []
        for take_left in range(max(0, count - len(right)), min(len(left), count) + 1):
            take_right = count - take_left
            alternatives.append({
                "partition_prefixes": {"0": take_left, "1": take_right},
                "rows": left[:take_left] + right[:take_right],
            })
        cases.append({
            "name": name,
            "source": filename,
            "row_count": count,
            "alternatives": alternatives,
        })
    return cases


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        computed = {
            "columns": [
                {"name": name, "label": name, "type": field_type}
                for name, field_type in FIELDS.items()
            ],
            "column_order": "exact",
            "row_order": "within_partition",
            "max_messages": LIMIT,
            "cases": expected_cases(),
        }
        if not args.check:
            print(json.dumps(computed, ensure_ascii=False, indent=2))
            return 0

        frozen = json.loads(args.expected.read_text(encoding="utf-8"))
        # JSON encoding distinguishes 1, 1.0 and true while preserving array order.
        if json.dumps(frozen, sort_keys=True) != json.dumps(computed, sort_keys=True):
            print("ORACLE_MISMATCH: expected.json differs from fixture calculation", file=sys.stderr)
            return 1
    except (OSError, ValueError, csv.Error):
        print("ORACLE_INPUT_ERROR: missing or invalid CSV fixture or expected JSON", file=sys.stderr)
        return 2
    print("IMPORTS_KAFKA_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

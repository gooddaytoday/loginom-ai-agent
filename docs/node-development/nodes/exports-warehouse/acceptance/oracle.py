#!/usr/bin/env python3
"""Oracle for the PRODUCT_EXPORT dimension on Firebird 2.5.9.

The observed policy is last_write_wins: A,15 followed by A,5 leaves A=5.
"""
import argparse
import csv
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BEFORE = {"A": "10", "B": "20"}


def apply_last_write_wins(csv_path):
    after = dict(BEFORE)
    with csv_path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            after[row["ProductKey"].strip()] = str(int(row["Amount"]))
    return dict(sorted(after.items()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--input", type=Path, default=HERE / "data/products-input.csv")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()

    after = apply_last_write_wins(args.input)
    if args.check:
        expected = json.loads(args.expected.read_text(encoding="utf-8"))["external_effects"]
        effect = {
            "kind": "dw_write",
            "target_node_type": "exports.warehouse",
            "cold_execute_forbidden": True,
            "expected_write_count": 1,
            "before": BEFORE,
            "after": after,
        }
        if expected != effect:
            print(f"ORACLE_MISMATCH: computed {effect}, fixture has {expected}", file=sys.stderr)
            return 1
        print("EXPORTS_WAREHOUSE_ORACLE_OK (last_write_wins)")
        return 0
    print(json.dumps(after, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

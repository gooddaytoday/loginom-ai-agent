#!/usr/bin/env python3
"""Stage-0 draft oracle for exports-warehouse (Firebird 2.5.9). Python 3 stdlib only.

Note: `last_write_wins` is the Stage-0 draft policy for duplicate key input
(`A,15` followed by `A,5`). Confirm observed Loginom DW behavior during live
Stage-0 discovery and freeze expected.json before handler implementation.
"""
import argparse
import csv
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent


def apply_policy(before, csv_path, policy="last_write_wins"):
    after = dict(before)
    seen_input = set()
    with csv_path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            key = row["ProductKey"].strip()
            amount = row["Amount"].strip()
            if policy == "last_write_wins":
                after[key] = amount
            elif policy == "first_write_wins":
                if key not in seen_input:
                    after[key] = amount
                    seen_input.add(key)
            elif policy == "sum":
                after[key] = str(int(after.get(key, "0")) + int(amount))
            else:
                raise ValueError(f"Unsupported policy: {policy}")
    return {k: after[k] for k in sorted(after)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--policy", choices=["last_write_wins", "first_write_wins", "sum"], default="last_write_wins")
    parser.add_argument("--input", type=Path, default=HERE / "data/products-input.csv")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()

    expected = json.loads(args.expected.read_text(encoding="utf-8"))
    effect = expected["external_effects"]
    computed = apply_policy(effect["before"], args.input, policy=args.policy)
    if args.check:
        if effect["after"] != computed:
            print(f"ORACLE_MISMATCH: expected {computed}, got {effect['after']}", file=sys.stderr)
            return 1
        print(f"EXPORTS_WAREHOUSE_ORACLE_OK ({args.policy})")
        return 0
    print(json.dumps(computed, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

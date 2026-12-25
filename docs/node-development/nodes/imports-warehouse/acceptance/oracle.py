#!/usr/bin/env python3
"""Stage-0 draft oracle for imports-warehouse (Firebird 2.5.9). Python 3 stdlib only."""
import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent


def compute_rows(seed):
    buckets = {product: [] for product in seed["product_order"]}
    for row in seed["sales"]:
        buckets[row["product"]].append(float(row["amount"]))
    rows = []
    for product in seed["product_order"]:
        values = buckets[product]
        total = round(sum(values), 6)
        count = len(values)
        rows.append({
            "Product": product,
            "AmountSum": total,
            "RowCount": count,
            "AmountMin": round(min(values), 6),
            "AmountMax": round(max(values), 6),
            "AmountAvg": round(total / count, 6),
        })
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--seed", type=Path, default=HERE / "seed/sales-seed.json")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()

    seed = json.loads(args.seed.read_text(encoding="utf-8"))
    computed = compute_rows(seed)
    if args.check:
        expected = json.loads(args.expected.read_text(encoding="utf-8"))
        out = expected["outputs"][0]
        expected_cols = ["Product", "AmountSum", "RowCount", "AmountMin", "AmountMax", "AmountAvg"]
        actual_cols = [col["name"] for col in out["columns"]]
        if out.get("column_order") != "exact" or actual_cols != expected_cols:
            print(f"ORACLE_SCHEMA_MISMATCH: expected exact {expected_cols}, got {out.get('column_order')} {actual_cols}", file=sys.stderr)
            return 1
        actual = out["rows"]
        if actual != computed:
            print(f"ORACLE_MISMATCH: expected {computed}, got {actual}", file=sys.stderr)
            return 1
        print("IMPORTS_WAREHOUSE_ORACLE_OK")
        return 0
    print(json.dumps(computed, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

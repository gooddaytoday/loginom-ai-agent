#!/usr/bin/env python3
"""Compute the frozen Sales aggregates from the independent Firebird row fixture."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
NODE_TYPE = "imports.warehouse"
COLUMN_TYPES = {
    "Product": "string",
    "AmountSum": "real",
    "RowCount": "integer",
    "AmountMin": "real",
    "AmountMax": "real",
    "AmountAvg": "real",
}


def aggregate_sales(seed):
    amounts_by_product = {}
    for sale in seed["sales"]:
        amounts_by_product.setdefault(sale["product"], []).append(float(sale["amount"]))
    if set(amounts_by_product) != set(seed["products"]):
        raise ValueError("Sales fact products differ from the frozen Product inventory")

    rows = []
    for product, amounts in sorted(amounts_by_product.items()):
        total = sum(amounts)
        rows.append({
            "Product": product,
            "AmountSum": total,
            "RowCount": len(amounts),
            "AmountMin": min(amounts),
            "AmountMax": max(amounts),
            "AmountAvg": total / len(amounts),
        })
    return rows


def row_multiset(rows):
    # JSON serialization also distinguishes an integer count from a float or bool.
    return Counter(json.dumps(row, sort_keys=True, allow_nan=False) for row in rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--seed", type=Path, default=HERE / "seed/sales-seed.json")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    computed = aggregate_sales(json.loads(args.seed.read_text(encoding="utf-8")))
    if not args.check:
        print(json.dumps(computed, ensure_ascii=False, indent=2))
        return 0

    expected = json.loads(args.expected.read_text(encoding="utf-8"))
    columns = [{"name": name, "type": field_type} for name, field_type in COLUMN_TYPES.items()]
    outputs = expected["outputs"]
    if (
        expected["nodes"] != [{"type": NODE_TYPE}]
        or len(outputs) != 1
        or outputs[0]["output_node_type"] != NODE_TYPE
        or outputs[0]["column_order"] != "exact"
        or outputs[0]["ordered"] is not False
        or outputs[0]["columns"] != columns
    ):
        print("ORACLE_SCHEMA_MISMATCH: expected one unordered Sales output with exact columns", file=sys.stderr)
        return 1
    if row_multiset(computed) != row_multiset(outputs[0]["rows"]):
        print(f"ORACLE_MISMATCH: computed {computed}, got {outputs[0]['rows']}", file=sys.stderr)
        return 1
    print("IMPORTS_WAREHOUSE_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

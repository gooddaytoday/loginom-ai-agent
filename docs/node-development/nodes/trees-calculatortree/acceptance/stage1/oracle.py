#!/usr/bin/env python3
"""Generate or check the Stage 1 synthetic order-tree expectations."""
import argparse
import csv
import json
from pathlib import Path
import sys


HERE = Path(__file__).resolve().parent
ITEM_FIELDS = ("RowID", "Price", "Qty")


def load_inputs():
    with (HERE / "data/items.csv").open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream)
        if tuple(next(reader)) != ITEM_FIELDS:
            raise ValueError("Unexpected item column names or order")
        items = [dict(zip(ITEM_FIELDS, map(int, row), strict=True)) for row in reader]
    order = json.loads((HERE / "data/order.json").read_text(encoding="utf-8"))
    row_ids = {item["RowID"] for item in items}
    replacement = order["replacement"]
    if any(type(value) is not int for value in (order["Discount"], replacement["RowID"], replacement["Qty"])):
        raise ValueError("Expected integer discount, replacement row and quantity")
    if len(row_ids) != len(items) or replacement["RowID"] not in row_ids:
        raise ValueError("Replacement must address one unique source row")
    return items, order


def projected_items(items, replacement=None):
    rows = []
    for item in items:
        price = item["Price"]
        quantity = item["Qty"]
        if replacement is not None and item["RowID"] == replacement["RowID"]:
            quantity = replacement["Qty"]
        rows.append({**item, "Qty": quantity, "Total": price * quantity})
    return rows


def compute():
    items, order = load_inputs()
    initial = projected_items(items)
    updated = projected_items(items, order["replacement"])
    # Paths identify schema entries. Array order and multiplicity live in the documents.
    source_schema = [
        {"path": "/Order", "name": "Order", "label": "Order", "type": "object"},
        {"path": "/Order/Items", "name": "Items", "label": "Items", "type": "object_array"},
        *[
            {"path": f"/Order/Items/{name}", "name": name, "label": name, "type": "integer"}
            for name in ITEM_FIELDS
        ],
        {"path": "/Order/Discount", "name": "Discount", "label": "Discount", "type": "integer"},
    ]
    output_schema = [
        *source_schema[:-1],
        {"path": "/Order/Items/Total", "name": "Total", "label": "Стоимость", "type": "integer"},
        source_schema[-1],
        {"path": "/Order/GrandTotal", "name": "GrandTotal", "label": "Итого", "type": "integer"},
    ]
    return {
        "source": {
            "logical_node": "OrderSource",
            "port_kind": "tree",
            "schema": source_schema,
            "document": {"Order": {"Items": items, "Discount": order["Discount"]}},
        },
        "result": {
            "port_kind": "tree",
            "schema": output_schema,
            "documents": {
                "initial": {"Order": {"Items": initial, "Discount": order["Discount"],
                                      "GrandTotal": sum(row["Total"] for row in initial)}},
                "replacement": {"Order": {"Items": updated, "Discount": order["Discount"],
                                          "GrandTotal": sum(row["Total"] for row in updated)}},
            },
        },
        "external_effects": None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    computed = compute()
    if not args.check:
        print(json.dumps(computed, ensure_ascii=False, indent=2, allow_nan=False))
        return 0

    expected = json.loads(args.expected.read_text(encoding="utf-8"))
    # Lists keep their order and cardinality. JSON comparison distinguishes bool, float and integer.
    if json.dumps(computed, sort_keys=True, allow_nan=False) != json.dumps(expected, sort_keys=True, allow_nan=False):
        print("ORACLE_MISMATCH: order-tree expectation differs from fixture", file=sys.stderr)
        return 1
    print("TREES_CALCULATORTREE_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

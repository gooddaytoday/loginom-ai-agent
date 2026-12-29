"""Rebuild the JSON value of the manual table-to-tree case from its CSV."""
import csv
import json
from pathlib import Path


def nullable(value, convert):
    return None if value == "?" else convert(value)


def main():
    source = Path(__file__).with_name("inputs") / "orders.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        items = [
            {
                "RowID": int(row["RowID"]),
                "OrderID": int(row["OrderID"]),
                "ExternalID": int(row["ExternalID"]),
                "details": {
                    "SKU": nullable(row["SKU"], str),
                    "Qty": nullable(row["Qty"], int),
                    "Price": nullable(row["Price"], float),
                    "Active": nullable(row["Active"], {"true": True, "false": False}.__getitem__),
                    "Note": nullable(row["Note"], str),
                },
            }
            for row in csv.DictReader(stream)
        ]
    print(json.dumps({"items": items}, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()

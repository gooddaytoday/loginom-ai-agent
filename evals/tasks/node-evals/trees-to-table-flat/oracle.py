#!/usr/bin/env python3
"""Flatten the items branch, emitting parent fields on the first row only."""

import csv
import json
import sys
from decimal import Decimal
from pathlib import Path


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/documents.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        row, = csv.DictReader(stream)
    document = json.loads(row["Document"], parse_float=Decimal)

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("id", "active", "sku", "qty", "price", "note"))
    for index, item in enumerate(document["items"]):
        parent = (document["id"], json.dumps(document["active"])) if index == 0 else ("?", "?")
        note = item.get("note")
        writer.writerow((*parent, item["sku"], item["qty"], item["price"], "?" if note is None else note))

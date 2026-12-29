#!/usr/bin/env python3
"""Compute expected gross and net integer cents from the source CSV."""

import csv
import sys
from pathlib import Path


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs" / "items.csv"
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Id", "GrossCents", "NetCents"))
    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            item_id = int(row["Id"])
            quantity, unit_cents = row["Quantity"], row["UnitCents"]
            if "?" in (quantity, unit_cents):
                writer.writerow((item_id, "?", "?"))
                continue
            gross = int(quantity) * int(unit_cents)
            discount = 0 if row["DiscountCents"] == "?" else int(row["DiscountCents"])
            writer.writerow((item_id, gross, gross - discount))

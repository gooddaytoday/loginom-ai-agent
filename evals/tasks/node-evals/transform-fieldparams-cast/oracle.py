#!/usr/bin/env python3
"""Compute the field projection independently of the Loginom node."""
import csv
from decimal import Decimal
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
FIELDS = ("Station", "Units", "RowID")


def cast_units(value):
    if value == "?":
        return None
    return round(Decimal(value))


def calculate(records):
    return [
        {"Station": record["station_code"],
         "Units": cast_units(record["measured_units"]),
         "RowID": int(record["id"])}
        for record in records
    ]


def main():
    with (ROOT / "inputs/field-parameters.csv").open(encoding="utf-8", newline="") as stream:
        rows = calculate(csv.DictReader(stream))
    writer = csv.DictWriter(sys.stdout, fieldnames=FIELDS, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({**row, "Units": "?" if row["Units"] is None else row["Units"]})


if __name__ == "__main__":
    main()

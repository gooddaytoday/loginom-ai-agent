#!/usr/bin/env python3
"""Compute the long table from configured source columns and types."""
import csv
from decimal import Decimal
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
METRICS = (("Faults", int, 4), ("Count", int, 4), ("Drift", Decimal, 3))
FIELDS = ("RowID", "Metric", "Reading", "Kind")


def calculate(records):
    rows = []
    for record in records:
        row_id = int(record["RowID"])
        for metric, convert, type_code in METRICS:
            raw = record[metric]
            if raw != "?":
                rows.append((row_id, metric, convert(raw), type_code))
    return rows


def main():
    with (ROOT / "inputs/metric-readings.csv").open(encoding="utf-8", newline="") as stream:
        rows = calculate(csv.DictReader(stream))
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(FIELDS)
    writer.writerows(rows)


if __name__ == "__main__":
    main()

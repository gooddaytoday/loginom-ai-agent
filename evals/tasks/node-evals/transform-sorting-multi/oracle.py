#!/usr/bin/env python3
"""Compute the sorted table using numeric keys and explicit NULL placement."""
import csv
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
FIELDS = ("RowID", "Batch", "Priority")


def sort_key(row):
    batch = row["Batch"]
    return (batch is not None, batch, -row["Priority"], row["RowID"])


def calculate(records):
    rows = ({"RowID": int(record["RowID"]),
             "Batch": None if record["Batch"] == "?" else int(record["Batch"]),
             "Priority": int(record["Priority"])}
            for record in records)
    return sorted(rows, key=sort_key)


def main():
    with (ROOT / "inputs/sort-readings.csv").open(encoding="utf-8", newline="") as stream:
        rows = calculate(csv.DictReader(stream))
    writer = csv.DictWriter(sys.stdout, fieldnames=FIELDS, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({**row, "Batch": "?" if row["Batch"] is None else row["Batch"]})


if __name__ == "__main__":
    main()

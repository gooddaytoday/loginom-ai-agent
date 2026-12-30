#!/usr/bin/env python3
"""Fill configured NULL cells by the observed mean, zero or a string constant."""

import csv
import sys
from decimal import Decimal
from pathlib import Path
from statistics import mean


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/measurements.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        columns = reader.fieldnames
        rows = list(reader)

    observed = [Decimal(row["Amount"]) for row in rows if row["Amount"] != "?"]
    replacements = {"Amount": format(mean(observed), "f") if observed else "?", "Count": "0", "Label": "unknown"}

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.DictWriter(sys.stdout, fieldnames=columns, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        for field, value in replacements.items():
            if row[field] == "?":
                row[field] = value
        writer.writerow(row)

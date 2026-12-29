#!/usr/bin/env python3
"""Evaluate the two groups of filter conditions on the input rows."""

import csv
import sys
from decimal import Decimal
from pathlib import Path


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/requests.csv"
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    with source.open(encoding="utf-8", newline="") as stream:
        rows = csv.DictReader(stream)
        writer = csv.DictWriter(sys.stdout, fieldnames=rows.fieldnames, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            region = row["Region"]
            amount = None if row["Amount"] == "?" else Decimal(row["Amount"])
            in_range = region == "North" and amount is not None and Decimal("10.5") <= amount < Decimal("20.5")
            needs_review = region == "Review" and amount is None
            if in_range or needs_review:
                writer.writerow(row)

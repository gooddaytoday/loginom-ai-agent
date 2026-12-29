#!/usr/bin/env python3
"""Aggregate nullable integer amounts by region."""

import csv
import sys
from collections import defaultdict
from decimal import Decimal
from pathlib import Path


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/amounts.csv"
    amounts_by_region = defaultdict(list)
    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            amount = None if row["Amount"] == "NULL" else int(row["Amount"])
            amounts_by_region[row["Region"]].append(amount)

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Region", "RowCount", "Total", "MinAmount", "MaxAmount", "MeanAmount"))
    for region, amounts in sorted(amounts_by_region.items()):
        valid = [amount for amount in amounts if amount is not None]
        if not valid:
            raise ValueError(f"{region}: this case requires a non-NULL Amount in each region")
        total = sum(valid)
        mean = Decimal(total) / len(valid)
        writer.writerow((region, len(amounts), total, min(valid), max(valid), format(mean, "f")))


if __name__ == "__main__":
    main()

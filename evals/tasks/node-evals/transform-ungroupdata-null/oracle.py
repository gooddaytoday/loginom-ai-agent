#!/usr/bin/env python3
"""Calculate shares without rounding or balancing and write the expected CSV."""
import csv
import sys
from collections import defaultdict
from decimal import Decimal
from pathlib import Path


def main():
    inputs = Path(__file__).with_name("inputs")
    shares_by_group = defaultdict(list)
    with (inputs / "edge-shares.csv").open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            if row["Share"] != "?":
                shares_by_group[row["Group"]].append((row["Item"], Decimal(row["Share"])))

    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Group", "Total", "Total_Rounded", "Item", "OutputValue"))
    with (inputs / "null-totals.csv").open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            group = row["Group"]
            if row["Total"] == "?":
                continue
            total = Decimal(row["Total"])
            for item, share in shares_by_group[group]:
                value = total * max(share, Decimal(0))
                writer.writerow((group, format(total, "f"), format(total, "f"), item, format(value.normalize(), "f")))


if __name__ == "__main__":
    main()

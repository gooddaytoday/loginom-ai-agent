#!/usr/bin/env python3
"""Compute line amounts with decimal arithmetic from the input CSV."""

import csv
import sys
from decimal import Decimal
from pathlib import Path


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/lines.csv"
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("LineId", "Qty", "UnitPrice", "Discount", "NetAmount"))

    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            amount = int(row["Qty"]) * Decimal(row["UnitPrice"]) - Decimal(row["Discount"])
            writer.writerow((row["LineId"], row["Qty"], row["UnitPrice"], row["Discount"], format(amount, "f")))


if __name__ == "__main__":
    main()

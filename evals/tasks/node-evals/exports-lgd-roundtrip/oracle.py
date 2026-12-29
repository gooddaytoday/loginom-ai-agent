#!/usr/bin/env python3
"""Emit the original typed rows expected after the native LGD round-trip."""

import csv
import sys
from decimal import Decimal
from pathlib import Path


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs" / "rows.csv"
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Id", "Code", "Amount"))
    with source.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            amount = row["Amount"]
            writer.writerow((int(row["Id"]), row["Code"], "?" if amount == "?" else Decimal(amount)))

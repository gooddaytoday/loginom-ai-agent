#!/usr/bin/env python3
"""Compute the ordered Calculator outputs from the one-row input."""
import argparse
import csv
from decimal import Decimal
from pathlib import Path
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "values",
        nargs="?",
        type=Path,
        default=Path(__file__).with_name("inputs") / "calculator-values.csv",
    )
    args = parser.parse_args()
    with args.values.open(encoding="utf-8", newline="") as source:
        values, = csv.DictReader(source)

    base = 2 * int(values["units"]) + 3
    amount = base * Decimal(values["rate"])
    title = values["label"] + " итог"

    sys.stdout.reconfigure(encoding="utf-8")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["remainder", "amount", "title", "below_limit"])
    writer.writerow([base - 19, amount, title, base < 20])


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Compute one-row differences in input order and write the expected CSV."""
import csv
import sys
from pathlib import Path


def main():
    source_path = Path(__file__).with_name("inputs") / "series.csv"
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("RowID", "Value_H_1", "Value", "Diff"))

    previous = "?"
    with source_path.open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            current = row["Value"]
            difference = "?" if "?" in (previous, current) else int(current) - int(previous)
            writer.writerow((row["RowID"], previous, current, difference))
            previous = current


if __name__ == "__main__":
    main()

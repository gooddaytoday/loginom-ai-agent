#!/usr/bin/env python3
"""Compute a case-sensitive left join using Loginom's matching NULL keys."""

import csv
import sys
from collections import defaultdict
from pathlib import Path


def main():
    inputs = Path(__file__).parent / "inputs"
    left_file, right_file = map(Path, sys.argv[1:]) if len(sys.argv) > 1 else (
        inputs / "left.csv", inputs / "right.csv",
    )

    matches_by_key = defaultdict(list)
    with right_file.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            # The reserved CSV token NULL represents the same missing key on either side.
            matches_by_key[row["RKey"]].append(row)
    for matches in matches_by_key.values():
        matches.sort(key=lambda row: int(row["RightId"]))

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("LeftId", "LKey", "LeftValue", "RightId", "RightValue"))
    with left_file.open(encoding="utf-8", newline="") as stream:
        left_rows = sorted(csv.DictReader(stream), key=lambda row: int(row["LeftId"]))
    for row in left_rows:
        matches = matches_by_key.get(row["LKey"])
        left_values = (row["LeftId"], row["LKey"], row["LeftValue"])
        if matches:
            for match in matches:
                writer.writerow((*left_values, match["RightId"], match["RightValue"]))
        else:
            writer.writerow((*left_values, "NULL", "NULL"))


if __name__ == "__main__":
    main()

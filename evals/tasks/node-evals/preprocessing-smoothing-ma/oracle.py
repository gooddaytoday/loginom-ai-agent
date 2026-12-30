#!/usr/bin/env python3
"""Compute the two-point moving means from the overlapping input windows."""

import csv
import sys
from decimal import Decimal
from pathlib import Path


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/windows.csv"
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("Window", "Position", "X", "X_S"))
    with source.open(encoding="utf-8", newline="") as stream:
        rows = csv.DictReader(stream)
        for first in rows:
            second = next(rows, None)
            if second is None or first["Window"] != second["Window"] or (first["Position"], second["Position"]) != ("1", "2"):
                raise ValueError("Each window must comprise two consecutive rows at positions 1 and 2")
            mean = (Decimal(first["X"]) + Decimal(second["X"])) / 2
            for row in (first, second):
                writer.writerow((row["Window"], row["Position"], row["X"], format(mean.normalize(), "f")))

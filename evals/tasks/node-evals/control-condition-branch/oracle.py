#!/usr/bin/env python3
"""Emit the same table expected on either selected Condition output."""

import csv
import sys
from pathlib import Path


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/orders.csv"
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    with source.open(encoding="utf-8", newline="") as stream:
        csv.writer(sys.stdout, lineterminator="\n").writerows(csv.reader(stream))

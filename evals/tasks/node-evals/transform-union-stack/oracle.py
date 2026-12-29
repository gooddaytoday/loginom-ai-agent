#!/usr/bin/env python3
"""Append rows in input order, aligning fields by their names."""

import csv
import sys
from pathlib import Path


if __name__ == "__main__":
    inputs = Path(__file__).parent / "inputs"
    main, appended = map(Path, sys.argv[1:]) if len(sys.argv) > 1 else (inputs / "main.csv", inputs / "append.csv")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    with main.open(encoding="utf-8", newline="") as first, appended.open(encoding="utf-8", newline="") as second:
        main_rows = csv.DictReader(first)
        appended_rows = csv.DictReader(second)
        if sorted(main_rows.fieldnames or []) != sorted(appended_rows.fieldnames or []):
            raise SystemExit("Both inputs must have the same columns by name")
        writer = csv.DictWriter(sys.stdout, fieldnames=main_rows.fieldnames, lineterminator="\n")
        writer.writeheader()
        writer.writerows(main_rows)
        writer.writerows(appended_rows)

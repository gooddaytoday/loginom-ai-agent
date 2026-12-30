#!/usr/bin/env python3
"""Project the selected fields from the first source row."""
import argparse
import csv
from pathlib import Path
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "rows",
        nargs="?",
        type=Path,
        default=Path(__file__).with_name("inputs") / "source-rows.csv",
    )
    args = parser.parse_args()
    with args.rows.open(encoding="utf-8", newline="") as source:
        first_row = next(csv.DictReader(source))

    columns = ["Region", "Enabled", "Units", "Rate"]
    sys.stdout.reconfigure(encoding="utf-8")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(columns)
    writer.writerow([first_row[name] for name in columns])


if __name__ == "__main__":
    main()

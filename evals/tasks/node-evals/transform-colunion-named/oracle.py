"""Pair input rows by position, then project the named output columns."""
import csv
from itertools import zip_longest
from pathlib import Path
import sys


def main():
    inputs = Path(__file__).with_name("inputs")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["RowID", "AttachedCode", "MainCode", "Rate", "Amount"])
    with (
        (inputs / "named-main.csv").open(encoding="utf-8", newline="") as main_stream,
        (inputs / "named-attached.csv").open(encoding="utf-8", newline="") as attached_stream,
    ):
        for main_row, attached_row in zip_longest(csv.DictReader(main_stream), csv.DictReader(attached_stream)):
            main_row = main_row or {}
            attached_row = attached_row or {}
            writer.writerow([
                main_row.get("RowID", "?"),
                attached_row.get("Code", "?"),
                main_row.get("Code", "?"),
                attached_row.get("Rate", "?"),
                main_row.get("Amount", "?"),
            ])


if __name__ == "__main__":
    main()

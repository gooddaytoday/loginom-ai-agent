#!/usr/bin/env python3
"""Check two exports against the source and each other without reproducing the PRNG."""
import argparse
import csv
from pathlib import Path


COLUMNS = ["RowID", "Class", "Value"]
SOURCE = Path(__file__).with_name("inputs") / "rows.csv"


def read_rows(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != COLUMNS:
            raise ValueError(f"{path.name}: expected columns {COLUMNS}")
        return [tuple(row) for row in reader]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("first", type=Path)
    parser.add_argument("second", type=Path)
    args = parser.parse_args()
    try:
        source_rows = set(read_rows(SOURCE))
        first = read_rows(args.first)
        second = read_rows(args.second)
        for path, rows in ((args.first, first), (args.second, second)):
            if len(rows) != 6:
                raise ValueError(f"{path.name}: expected 6 rows")
            if any(row not in source_rows for row in rows):
                raise ValueError(f"{path.name}: row does not match the source")
            if len({row[0] for row in rows}) != len(rows):
                raise ValueError(f"{path.name}: duplicate RowID")
        if first != second:
            raise ValueError("repeated sample differs in values or row order")
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

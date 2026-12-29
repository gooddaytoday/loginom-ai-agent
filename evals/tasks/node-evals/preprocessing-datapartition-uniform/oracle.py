#!/usr/bin/env python3
"""Check both runs of all partition ports without reproducing the Loginom PRNG."""
import argparse
import csv
from pathlib import Path


COLUMNS = ["RowID", "Class", "Value"]
COMBINED_COLUMNS = ["IsTestSet", *COLUMNS]
SOURCE = Path(__file__).with_name("inputs") / "rows.csv"


def read_rows(path, columns):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != columns:
            raise ValueError(f"{path.name}: expected columns {columns}")
        return [tuple(row) for row in reader]


def check_subset(path, source_rows, count):
    rows = read_rows(path, COLUMNS)
    if len(rows) != count:
        raise ValueError(f"{path.name}: expected {count} rows")
    if any(row not in source_rows for row in rows):
        raise ValueError(f"{path.name}: row does not match the source")
    if len({row[0] for row in rows}) != len(rows):
        raise ValueError(f"{path.name}: duplicate RowID")
    return rows


def check_run(combined_path, train_path, test_path, source_rows):
    train = check_subset(train_path, source_rows, 6)
    test = check_subset(test_path, source_rows, 4)
    if {row[0] for row in train} & {row[0] for row in test}:
        raise ValueError("train and test share a RowID")

    combined = read_rows(combined_path, COMBINED_COLUMNS)
    if any(len(row) != len(COMBINED_COLUMNS) for row in combined):
        raise ValueError(f"{combined_path.name}: invalid row width")
    combined = [(flag.casefold(), *row) for flag, *row in combined]
    expected = [("false", *row) for row in train] + [("true", *row) for row in test]
    if combined != expected:
        raise ValueError(f"{combined_path.name}: expected train then test with matching IsTestSet")
    return train, test


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("combined1", "train1", "test1", "combined2", "train2", "test2"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        source_rows = set(read_rows(SOURCE, COLUMNS))
        first = check_run(args.combined1, args.train1, args.test1, source_rows)
        second = check_run(args.combined2, args.train2, args.test2, source_rows)
        if first != second:
            raise ValueError("repeated partition differs in values or row order")
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

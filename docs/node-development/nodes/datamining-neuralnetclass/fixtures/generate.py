#!/usr/bin/env python3
"""Generate the Stage 0 CSV inputs using only synthetic data."""

import argparse
import csv
from decimal import Decimal
from pathlib import Path


COLUMNS = ("RowID", "X", "Y", "Class", "IsTest")
CENTERS = ((-300, -300, "A"), (0, 300, "B"), (300, -300, "C"))
SWAP_LABEL = {"A": "B", "B": "A", "C": "C"}


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(COLUMNS)
        writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data_dir", type=Path)
    target = parser.parse_args().data_dir

    # All coordinates start in hundredths to avoid binary rounding.
    train = [
        (group * 12 + i + 1, Decimal(x + (i % 4) * 10 - 15) / 100,
         Decimal(y + (i // 4 - 1) * 10) / 100, label, "false")
        for group, (x, y, label) in enumerate(CENTERS)
        for i in range(12)
    ]
    holdout = [
        (101 + group * 3 + i, Decimal(x + dx) / 100, Decimal(y) / 100, label, "true")
        for group, (x, y, label) in enumerate(CENTERS)
        for i, dx in enumerate((0, -5, 5))
    ]
    replacement = [
        (row_id, x + Decimal("0.10"), y, SWAP_LABEL[label], is_test)
        for row_id, x, y, label, is_test in train
    ]
    for name, rows in (("train", train), ("holdout", holdout), ("replace", replacement)):
        write_csv(target / f"{name}.csv", rows)
        write_csv(target / "binary" / f"{name}.csv", (
            (row_id, x, y, "A" if label == "C" else label, is_test)
            for row_id, x, y, label, is_test in rows
        ))

    write_csv(target / "empty.csv", ())
    write_csv(target / "null.csv", (
        (1, "?", train[0][2], "A", "false"),
        (2, train[1][1], train[1][2], "?", "false"),
        (3, train[2][1], train[2][2], "", "false"),
        *train[3:],
    ))
    write_csv(target / "invalid.csv", (
        (1, "text", train[0][2], "A", "false"),
        *train[1:],
    ))


if __name__ == "__main__":
    main()

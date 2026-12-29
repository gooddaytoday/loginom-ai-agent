#!/usr/bin/env python3
"""Compute a null-safe left join, preserving lookup multiplicity."""
import csv
import sys
from pathlib import Path

DATA = Path(__file__).with_name("data")


def load(name):
    with (DATA / name).open(encoding="utf-8", newline="") as source:
        return list(csv.DictReader(source))


def key(row):
    return None if row["Key"] == "?" else int(row["Key"])


main = load("main.csv")
lookup = load("ref-b-duplicates.csv")
writer = csv.writer(sys.stdout, lineterminator="\n")
writer.writerow(["RowID", "Key", "Amount", "Note", "RefName", "RefRate"])
for row in sorted(main, key=lambda row: int(row["RowID"])):
    matches = sorted((item["Name"], item["Rate"]) for item in lookup if key(item) == key(row))
    for name, rate in matches or [("?", "?")]:
        writer.writerow([row["RowID"], row["Key"], row["Amount"], row["Note"], name, rate])

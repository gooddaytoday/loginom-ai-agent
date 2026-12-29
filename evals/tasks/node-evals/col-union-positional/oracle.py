#!/usr/bin/env python3
"""Pair CSV rows by position, cycling the shorter input."""
import csv
import sys
from pathlib import Path

DATA = Path(__file__).with_name("data")


def load(name):
    with (DATA / name).open(encoding="utf-8", newline="") as source:
        return list(csv.DictReader(source))


main = load("main.csv")
attached = load("attached.csv")
writer = csv.writer(sys.stdout, lineterminator="\n")
writer.writerow(["RowID", "MainCode", "Amount", "AttachedID", "AttachedCode"])
for i in range(max(len(main), len(attached))):
    left, right = main[i % len(main)], attached[i % len(attached)]
    writer.writerow([left["RowID"], left["Code"], left["Amount"], right["AttachedID"], right["Code"]])

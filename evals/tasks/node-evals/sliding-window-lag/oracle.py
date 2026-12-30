#!/usr/bin/env python3
"""Compute the complete sliding windows from original row positions."""
import csv
import sys
from pathlib import Path

with Path(__file__).with_name("data").joinpath("sales.csv").open(encoding="utf-8", newline="") as source:
    rows = list(csv.DictReader(source))

writer = csv.writer(sys.stdout, lineterminator="\n")
writer.writerow(["Month", "Sales_H_3", "Sales_H_2", "Sales_H_1", "Sales", "Sales_F_1", "Price_H_1", "Price"])
for i in range(3, len(rows) - 1):
    writer.writerow([rows[i]["Month"], *(row["Sales"] for row in rows[i-3:i+2]), rows[i-1]["Price"], rows[i]["Price"]])

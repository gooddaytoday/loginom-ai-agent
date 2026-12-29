#!/usr/bin/env python3
"""Compute one exact lookup per source row from the internal rule table fixture."""
import csv
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
FIELDS = ("RowID", "Code", "Code_Replaced", "Region")


def nullable(value):
    return None if value == "?" else value


def calculate(records, rules):
    replacements = {}
    for rule in rules:
        key = nullable(rule["Search"])
        if key in replacements:
            raise ValueError(f"duplicate replacement key: {key!r}")
        replacements[key] = nullable(rule["Replacement"])

    rows = []
    for record in records:
        code = nullable(record["Code"])
        rows.append({"RowID": int(record["RowID"]),
                     "Code": replacements.get(code, code),
                     "Code_Replaced": code in replacements,
                     "Region": record["Region"]})
    return rows


def main():
    with (ROOT / "inputs/replacement-source.csv").open(encoding="utf-8", newline="") as source, (
        ROOT / "inputs/replacement-rules.csv"
    ).open(encoding="utf-8", newline="") as rules:
        rows = calculate(csv.DictReader(source), csv.DictReader(rules))
    writer = csv.DictWriter(sys.stdout, fieldnames=FIELDS, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({**row, "Code": "?" if row["Code"] is None else row["Code"],
                         "Code_Replaced": str(row["Code_Replaced"])})


if __name__ == "__main__":
    main()

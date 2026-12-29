#!/usr/bin/env python3
"""Compute one exact replacement per variable from the source values."""
import argparse
import csv
from pathlib import Path
import sys


def match_key(value, kind):
    if kind == "integer" and value != "?":
        return int(value)
    return value


def main():
    inputs = Path(__file__).with_name("inputs")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("values", nargs="?", type=Path, default=inputs / "replace-values.csv")
    parser.add_argument("rules", nargs="?", type=Path, default=inputs / "replace-rules.csv")
    args = parser.parse_args()
    with args.values.open(encoding="utf-8", newline="") as source:
        variables = list(csv.DictReader(source))
        types = {variable["name"]: variable["type"] for variable in variables}
    with args.rules.open(encoding="utf-8", newline="") as source:
        replacements = {
            (rule["name"], match_key(rule["from"], types[rule["name"]])): rule["to"]
            for rule in csv.DictReader(source)
        }

    result = []
    for variable in variables:
        name, value = variable["name"], variable["value"]
        result.append(replacements.get((name, match_key(value, types[name])), value))

    sys.stdout.reconfigure(encoding="utf-8")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow([variable["name"] for variable in variables])
    writer.writerow(result)


if __name__ == "__main__":
    main()

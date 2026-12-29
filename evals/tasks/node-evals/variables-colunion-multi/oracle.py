#!/usr/bin/env python3
"""Append the three ordered inputs and assign unique names in input order."""
import argparse
import csv
from pathlib import Path
import re
import sys


def unique_name(name, used):
    if name not in used:
        return name

    suffix = re.search(r"[0-9]+$", name)
    stem = name[:suffix.start()] if suffix else name + "_"
    number = int(suffix.group()) + 1 if suffix else 1
    while f"{stem}{number}" in used:
        number += 1
    return f"{stem}{number}"


def main():
    inputs = Path(__file__).with_name("inputs")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("left", nargs="?", type=Path, default=inputs / "union-left.csv")
    parser.add_argument("right", nargs="?", type=Path, default=inputs / "union-right.csv")
    parser.add_argument("third", nargs="?", type=Path, default=inputs / "union-third.csv")
    args = parser.parse_args()

    result = {}
    for path in (args.left, args.right, args.third):
        with path.open(encoding="utf-8", newline="") as source:
            for variable in csv.DictReader(source):
                name = unique_name(variable["name"], result)
                result[name] = variable["value"]

    sys.stdout.reconfigure(encoding="utf-8")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(result)
    writer.writerow(result.values())


if __name__ == "__main__":
    main()

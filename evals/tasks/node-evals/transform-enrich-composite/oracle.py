"""Join the two CSV tables by (Code, Zone), preserving all left rows."""
import csv
from collections import defaultdict
from pathlib import Path
import sys


def composite_key(row):
    code = None if row["Code"] == "?" else int(row["Code"])
    zone = None if row["Zone"] == "?" else row["Zone"]
    return code, zone


def main():
    inputs = Path(__file__).with_name("inputs")
    names = defaultdict(list)
    with (inputs / "composite-ref.csv").open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            names[composite_key(row)].append(row["Name"])

    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["RowID", "Code", "Zone", "RefName"])
    with (inputs / "composite-main.csv").open(encoding="utf-8", newline="") as stream:
        for row in sorted(csv.DictReader(stream), key=lambda row: int(row["RowID"])):
            for name in names.get(composite_key(row), ["?"]):
                writer.writerow([row["RowID"], row["Code"], row["Zone"], name])


if __name__ == "__main__":
    main()

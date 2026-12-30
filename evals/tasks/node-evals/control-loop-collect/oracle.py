"""Collect the inclusive end of each page, one iteration per input row."""
import csv
import sys
from pathlib import Path


def collect(rows):
    for row in rows:
        page, limit, skip = map(int, row)
        if page < 1 or limit < 1 or skip < 0:
            raise ValueError("invalid page, size or offset")
        yield page, limit, skip, skip + limit - 1


if __name__ == "__main__":
    source = Path(__file__).with_name("inputs") / "pages.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader) != ["PageNo", "Limit", "Skip"]:
            raise ValueError("unexpected page schema")
        writer = csv.writer(sys.stdout, lineterminator="\n")
        writer.writerow(["PageNo", "Limit", "Skip", "LastIndex"])
        writer.writerows(collect(reader))

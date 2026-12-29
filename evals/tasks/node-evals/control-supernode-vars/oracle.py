"""Compute the single output row from the ordered variable definitions."""
import csv
import json
import sys
from pathlib import Path


def calculate(params):
    if [p["name"] for p in params] != ["Page", "Limit"]:
        raise ValueError("expected Page and Limit in that order")
    if any(p["type"] != "integer" or type(p["value"]) is not int for p in params):
        raise ValueError("both definitions must contain non-null integers")
    page, limit = (p["value"] for p in params)
    return page * limit, page, limit


if __name__ == "__main__":
    source = Path(__file__).with_name("inputs") / "params.json"
    row = calculate(json.loads(source.read_text(encoding="utf-8")))
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["Skip", "Page", "Limit"])
    writer.writerow(row)

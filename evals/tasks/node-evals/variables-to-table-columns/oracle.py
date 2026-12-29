#!/usr/bin/env python3
"""Convert the authored variable list to one wide CSV record."""
import csv
import json
import sys
from datetime import datetime
from pathlib import Path


def cell(variable):
    value = variable["value"]
    if value is None:
        return "?"
    if variable["type"] == "datetime":
        return datetime.fromisoformat(value).isoformat(timespec="milliseconds")
    return value


variables = json.loads(Path(__file__).with_name("data").joinpath("variables.json").read_text(encoding="utf-8"))
writer = csv.writer(sys.stdout, lineterminator="\n")
writer.writerow([variable["name"] for variable in variables])
writer.writerow([cell(variable) for variable in variables])

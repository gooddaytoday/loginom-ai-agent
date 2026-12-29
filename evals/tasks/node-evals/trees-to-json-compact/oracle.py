#!/usr/bin/env python3
"""Serialize the typed object tree as a single compact JSON cell."""

import csv
import json
import sys
from pathlib import Path


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "inputs/documents.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        row, = csv.DictReader(stream)
    document = json.loads(row["Document"])
    for item in document["items"]:
        item.setdefault("note", None)

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("JSON",))
    writer.writerow((json.dumps(document, ensure_ascii=False, separators=(",", ":")),))

"""Rebuild the object after automatic JSON-to-tree leaf materialization."""
import csv
import json
from pathlib import Path


def main():
    source = Path(__file__).with_name("inputs") / "documents.csv"
    with source.open(encoding="utf-8", newline="") as stream:
        row, = csv.DictReader(stream)
    document = json.loads(row["Document"])
    items = document["items"]
    fields = dict.fromkeys(field for item in items for field in item)
    document["items"] = [{field: item.get(field) for field in fields} for item in items]
    print(json.dumps(document, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()

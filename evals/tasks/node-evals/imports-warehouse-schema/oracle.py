import csv
import json
import sys
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path


def summarize(source):
    fixture = json.loads(source.read_text(encoding="utf-8"), parse_float=Decimal)
    counts = Counter()
    volumes = defaultdict(Decimal)
    for row in fixture["rows"]:
        sku = row["Item>SKU"]
        counts[sku] += 1
        volumes[sku] += row["Volume"]
    for sku in sorted(counts):
        yield counts[sku], sku, format(volumes[sku].normalize(), "f")


if __name__ == "__main__":
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("inputs") / "warehouse.json"
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("RecordCount", "ItemSKU", "VolumeSum"))
    writer.writerows(summarize(source))

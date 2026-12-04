#!/usr/bin/env python3
"""Independent CSV-byte oracle; no Loginom, model output or expected-file input."""
import csv
import io
import json
import sys
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read(name):
    return list(csv.DictReader(io.StringIO((ROOT / "data" / name).read_bytes().decode("utf-8"), newline="")))


NODE_TYPES = ['transform.cross_table']
OUTPUT_TYPE = 'export_input'
ORDERED = False
COLUMNS = [('Region', 'string'), ('Office', 'real'), ('Warehouse', 'real'), ('Tech', 'real')]

totals = defaultdict(Decimal)
for sale in read("sales.csv"):
    totals[sale["Region"], sale["Category"]] += Decimal(sale["Amount"])
rows = [{"Region": region, **{name: float(totals[region, category])
        for category, name in [("Офис", "Office"), ("Склад", "Warehouse"), ("Техника", "Tech")]}}
        for region in sorted({key[0] for key in totals})]

expected = {
    "package_path": sys.argv[1] if len(sys.argv) > 1 else "/demo-2026-10-22/s5-pivot.lgp",
    "nodes": [{"type": kind} for kind in NODE_TYPES],
    "outputs": [{
        "output_node_type": OUTPUT_TYPE,
        "export_source": {"type": "transform.cross_table", "port": 0},
        "ordered": ORDERED,
        "column_order": "exact",
        "columns": [{"name": name, "label_any": True, "type": kind} for name, kind in COLUMNS],
        "rows": rows,
    }],
}
encoded = json.dumps(expected, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
sys.stdout.buffer.write(encoded.encode("utf-8"))

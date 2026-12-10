#!/usr/bin/env python3
"""Stage-3 access scenario 'split-wsdl-basic-op-token': expectations from items.csv and the fixture Sum contract.

Independent of Loginom, the runtime and the network. Sum(RequestId, Item*) returns
Total = sum(Item) and echoes RequestId (fixture README, SOAP section). One request
per input row; the native request identifier is the zero-based row index
(stage-0 discovery, Calculator/Divide: IDs 0, 1, 2 for three rows).
"""
import argparse
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LABEL = "Сумма: раздельный доступ"
INT32 = (-2**31, 2**31 - 1)


def generate():
    with (ROOT / "data/items.csv").open(encoding="utf-8", newline="") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != ["RequestId", "Item"]:
            raise ValueError("Unexpected input schema")
        rows = list(reader)
    if not 1 <= len(rows) <= 100 or len({r["RequestId"] for r in rows}) != len(rows):
        raise ValueError("Expected 1..100 distinct RequestId values")
    out = []
    for index, row in enumerate(rows):
        item = int(row["Item"])
        if item < 0 or not INT32[0] <= item <= INT32[1]:
            raise ValueError("Only non-negative xsd:int items (negative ones give a SOAP fault)")
        out.append({"RequestID": index, "Total": item, "RequestId_1": row["RequestId"]})
    columns = [("RequestID", "integer", "Идентификатор запроса"), ("Total", "integer", "SumResponse.Total"), ("RequestId_1", "string", "SumResponse.RequestId")]
    return {"package_path": "{{PACKAGE_PATH}}",
            "nodes": [{"type": "imports.text"}, {"type": "integration.soap_request", "label": LABEL}],
            "outputs": [{"output_node_type": "integration.soap_request", "output_node_label": LABEL,
                         "output_port": 0, "ordered": True,
                         "columns": [{"name": name, "type": kind, "label": label}
                                     for name, kind, label in columns],
                         "rows": out}]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    content = json.dumps(generate(), ensure_ascii=False, indent=2) + "\n"
    target = ROOT / "expected.json"
    if args.write:
        target.write_text(content, encoding="utf-8")
    elif target.read_text(encoding="utf-8") != content:
        raise SystemExit("STALE: expected.json")
    print("Expectations verified; not a live/cold PASS.")


if __name__ == "__main__":
    main()

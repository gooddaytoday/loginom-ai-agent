#!/usr/bin/env python3
"""Compute the offline Order/Item reference from the synthetic CSV and XSD."""
import argparse
import csv
from datetime import datetime, timedelta, timezone
from html import unescape
import json
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
SCHEMA = DATA / "order.xsd"
DEFAULT_ZONE = timezone(timedelta(hours=2))


def parse_document(cell, decode_entities):
    if cell == "?":
        return None, "null_xml"
    if cell == "":
        return None, "empty_xml"
    xml = unescape(cell) if decode_entities else cell
    if "<!DOCTYPE" in xml:
        raise ValueError("the synthetic inputs must not declare a DTD")
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return None, "malformed_xml"

    check = subprocess.run(
        ["xmllint", "--nonet", "--noout", "--schema", str(SCHEMA), "-"],
        input=xml.encode("utf-8"),
        capture_output=True,
    )
    if check.returncode == 3:
        return None, "invalid_xsd"
    if check.returncode != 0:
        raise ValueError(f"xmllint failed with exit code {check.returncode}")
    return root, "ok"


def utc_text(value):
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=DEFAULT_ZONE)
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def table(fields, rows):
    return {
        "columns": [{"name": name, "type": field_type} for name, field_type in fields],
        "rows": rows,
    }


def run_case(filename, *, id_mode="field", stop=False, decode_entities=False, with_time=False):
    with (DATA / filename).open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if reader.fieldnames != ["RequestId", "Xml"]:
            raise ValueError(f"unexpected columns in {filename}")
        inputs = list(reader)
    if id_mode == "whole" and len(inputs) != 1:
        raise ValueError("whole-dataset case requires exactly one input document")

    id_fields = {
        "field": [("RequestId", "integer")],
        "row": [("RowId", "integer")],
        "whole": [],
    }[id_mode]
    item_fields = [("Amount", "integer")]
    if with_time:
        item_fields = [("Ref", "string"), *item_fields, ("At", "datetime")]
    items, diagnostics = [], []
    for row_index, record in enumerate(inputs):
        request_id = int(record["RequestId"])
        ids = {"field": [request_id], "row": [row_index], "whole": []}[id_mode]
        root, status = parse_document(record["Xml"], decode_entities)
        diagnostics.append([*ids, status])
        if root is None:
            if stop:
                break
            continue
        for item in root.findall("Item"):
            amount = int(item.findtext("Amount"))
            values = [root.attrib["Ref"], amount, utc_text(item.findtext("At"))] if with_time else [amount]
            items.append([*ids, *values])

    return {
        "source": filename,
        "outputs": [
            table([*id_fields, *item_fields], items),
            table([*id_fields, ("Status", "string")], diagnostics),
        ],
    }


def build_reference():
    return {
        "status": "offline_reference_pending_studio_confirmation",
        "output_roles": ["items", "document_diagnostics"],
        "external_effects": {"writes": []},
        "scenarios": {
            "continue": run_case("documents.csv"),
            "row_id": run_case("documents.csv", id_mode="row"),
            "whole_dataset": run_case("one.csv", id_mode="whole"),
            "stop": run_case("documents.csv", stop=True),
            "replacement": run_case("corrected.csv"),
            "strict_time": run_case("xsd-time.csv", with_time=True),
            "escaped_literal": run_case("escaped.csv"),
            "unescape": run_case("escaped.csv", decode_entities=True),
            "empty": run_case("empty.csv"),
            "null_and_empty_cells": run_case("null.csv"),
        },
    }


def canonical_json(value):
    # JSON comparison preserves array order and distinguishes ints, floats and bools.
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        computed = build_reference()
        if not args.check:
            print(json.dumps(computed, ensure_ascii=False, indent=2))
            return 0
        expected = json.loads(args.expected.read_text(encoding="utf-8"))
        if canonical_json(computed) != canonical_json(expected):
            print("ORACLE_MISMATCH: expected.json differs from the computed reference", file=sys.stderr)
            return 1
    except (OSError, ValueError, csv.Error) as error:
        print(f"ORACLE_ERROR: {error}", file=sys.stderr)
        return 2
    print("EXTRACT_XML_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

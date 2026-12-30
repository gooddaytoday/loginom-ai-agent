#!/usr/bin/env python3
"""Recompute the synthetic XML reference and input manifest without Loginom."""

import argparse
from codecs import BOM_UTF8
import csv
from datetime import datetime
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from xml.sax.saxutils import escape


HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
MANIFEST = HERE.parent / "fixtures/manifest.json"
NAMESPACE = "urn:loginom:fixtures:exports-xml"
CASES = ("xml-source", "duplicates", "empty", "replace")
MAPPING = (
    ("Id", "integer", "@Id", "xs:int"),
    ("Text", "string", "@Text", "xs:string"),
    ("Occurred", "datetime", "Timing/Value", "xs:dateTime"),
    ("Amount", "real", "Details/Value", "xs:decimal"),
)
ATTR_ESCAPES = {"\t": "&#x9;", "\n": "&#xA;", "\r": "&#xD;", '"': "&quot;", "'": "&apos;"}


def read_rows(case):
    with (DATA / f"{case}.csv").open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != [column for column, *_ in MAPPING]:
            raise ValueError(f"{case}: CSV header differs from the ordered input fields")
        for index, row in enumerate(reader, 1):
            if len(row) != len(MAPPING):
                raise ValueError(f"{case}: row {index} has the wrong number of fields")
            raw_id, text, occurred, amount = row
            if not re.fullmatch(r"[+-]?[0-9]+", raw_id) or not -(2**31) <= int(raw_id) < 2**31:
                raise ValueError(f"{case}: row {index} requires an xs:int Id")
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}", occurred):
                raise ValueError(f"{case}: row {index} requires a civil dateTime with milliseconds")
            datetime.fromisoformat(occurred)
            if amount != r"\N" and not re.fullmatch(r"[+-]?[0-9]+(?:\.[0-9]+)?", amount):
                raise ValueError(f"{case}: row {index} requires a decimal or the NULL marker")
            yield {
                "@Id": int(raw_id),
                "@Text": None if text == r"\N" else text,
                "Timing/Value": occurred,
                "Details/Value": None if amount == r"\N" else format(Decimal(amount), "f"),
            }


def reference_xml(rows):
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<Export xmlns="{NAMESPACE}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    ]
    for row in rows:
        text = row["@Text"]
        text_attribute = "" if text is None else f' Text="{escape(text, ATTR_ESCAPES)}"'
        amount = row["Details/Value"]
        amount_element = '<Value xsi:nil="true"/>' if amount is None else f"<Value>{amount}</Value>"
        lines.extend([
            f'\t<Row Id="{row["@Id"]}"{text_attribute}>',
            f'\t\t<Timing><Value>{row["Timing/Value"]}</Value></Timing>',
            f"\t\t<Details>{amount_element}</Details>",
            "\t</Row>",
        ])
    lines.append("</Export>")
    return BOM_UTF8 + ("\n".join(lines) + "\n").encode("utf-8")


def byte_facts(payload):
    return {"size_bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest()}


def input_manifest():
    return {
        "origin": "synthetic Stage 0 fixtures",
        "csv": {
            "encoding": "UTF-8",
            "delimiter": ",",
            "decimal_separator": ".",
            "null_marker": r"\N",
            "columns": [
                {"name": name, "label": name, "type": field_type}
                for name, field_type, _, _ in MAPPING
            ],
        },
        "files": [
            {"path": f"acceptance/data/{name}", **byte_facts((DATA / name).read_bytes())}
            for name in ("schema.xsd", *(f"{case}.csv" for case in CASES))
        ],
    }


def expected_output(*, validate_xml=False):
    files = []
    for case in CASES:
        rows = list(read_rows(case))
        xml = reference_xml(rows)
        if validate_xml:
            result = subprocess.run(
                ["xmllint", "--nonet", "--noout", "--schema", "schema.xsd", "-"],
                cwd=DATA,
                input=xml,
                capture_output=True,
            )
            if result.returncode:
                details = result.stderr.decode("utf-8", errors="replace").strip()
                raise ValueError(f"{case}: XSD validation failed (xmllint {result.returncode})\n{details}")
        files.append({
            "case": case,
            "input": f"{case}.csv",
            "destination": f"stage0-{case}.xml",
            "format": "xml",
            "row_count": len(rows),
            "rows": rows,
            "reference_bytes": byte_facts(xml),
        })
    return {
        "contract": "exports-xml Stage 0 proposal",
        "nodes": [{"type": "exports.xml", "mode": "xsd"}],
        "xml": {
            "schema": "schema.xsd",
            "namespace": NAMESPACE,
            "root": "Export",
            "record_path": "Export/Row",
            "fields": [
                {"source": name, "path": path, "type": xml_type}
                for name, _, path, xml_type in MAPPING
            ],
            "null_text": "omit_attribute",
            "empty_text": "empty_attribute",
            "null_amount": "xsi:nil",
            "datetime_timezone": "omit",
            "encoding": "UTF-8",
            "bom": True,
            "indent": True,
            "escape_attribute_whitespace": True,
            "escape_quotes": True,
        },
        "duplicate_policy": {
            "kind": "preserve_all_in_input_order",
            "case": "duplicates",
            "key": "@Text",
            "value": "Details/Value",
        },
        "files": files,
        "external_effects": {
            "kind": "create_xml",
            "scope": "private_run_directory",
            "before": "destination_absent",
            "after": "one_new_complete_xsd_valid_file_at_exact_destination",
            "writes_per_case": 1,
            "overwrite_allowed": False,
            "other_file_changes_allowed": False,
            "cold_execute_forbidden": True,
            "retry_requires_reconciliation": True,
        },
    }


def json_text(value, *, sort_keys=False):
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=sort_keys, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--check", action="store_true", help="validate reference XML and compare both frozen JSON files",
    )
    mode.add_argument("--manifest", action="store_true", help="print the input manifest")
    mode.add_argument("--reference", choices=CASES, help="write reference XML bytes to stdout")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        if args.reference:
            sys.stdout.buffer.write(reference_xml(read_rows(args.reference)))
        elif args.manifest:
            print(json_text(input_manifest()))
        elif args.check:
            for path, computed in ((args.expected, expected_output(validate_xml=True)), (MANIFEST, input_manifest())):
                frozen = json.loads(path.read_text(encoding="utf-8"))
                if json_text(frozen, sort_keys=True) != json_text(computed, sort_keys=True):
                    print(f"ORACLE_MISMATCH: {path.name}", file=sys.stderr)
                    return 1
            print("EXPORTS_XML_ORACLE_OK")
        else:
            print(json_text(expected_output()))
    except (OSError, ValueError, csv.Error) as error:
        print(f"ORACLE_ERROR: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

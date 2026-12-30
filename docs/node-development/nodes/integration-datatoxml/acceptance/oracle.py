#!/usr/bin/env python3
"""Compute and validate the DataToXml semantic reference with Python and lxml."""

import argparse
import csv
from datetime import date, datetime
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from lxml import etree

HERE = Path(__file__).resolve().parent
NS = "{urn:example:orders}"
COLUMNS = {"Group": "string", "Item": "integer", "When": "datetime"}
PARSERS = {"string": str, "integer": int, "datetime": datetime.fromisoformat, "date": date.fromisoformat}
ORDERS = ("orders.csv", "orders-replaced.csv")
PROBES = "fixtures/probes/"


def load_fixtures():
    manifest = json.loads((HERE / "fixtures/manifest.json").read_text(encoding="utf-8"))
    tables = {}
    for name, metadata in manifest["files"].items():
        path = HERE / name
        raw = path.read_bytes()
        if (len(raw), sha256(raw).hexdigest()) != (metadata["bytes"], metadata["sha256"]):
            raise ValueError(f"{name}: byte count or SHA-256 differs from manifest")
        if path.suffix != ".csv":
            continue
        columns = dict(COLUMNS)
        if name == PROBES + "types-escaping.csv":
            columns.update({"Date": "date", "Note": "string"})
        if metadata["columns"] != [{"name": key, "type": kind} for key, kind in columns.items()]:
            raise ValueError(f"{name}: column names, order or types differ from fixture contract")
        with path.open(encoding=metadata["encoding"], newline="") as stream:
            reader = csv.reader(stream, delimiter=manifest["csv"]["delimiter"], strict=True)
            if next(reader, []) != list(columns):
                raise ValueError(f"{name}: unexpected header")
            rows = [
                {
                    key: None if value == manifest["csv"]["null_marker"] else PARSERS[kind](value)
                    for (key, kind), value in zip(columns.items(), row, strict=True)
                }
                for row in reader
            ]
        if len(rows) != metadata["rows"]:
            raise ValueError(f"{name}: row count differs from manifest")
        tables[name] = rows
    return tables


def xml_for(rows):
    order = etree.Element(NS + "Order", nsmap={None: NS[1:-1]})
    for row in rows:
        item = etree.SubElement(order, NS + "Item")
        if "Note" in row:
            item.set("Note", row["Note"])
        etree.SubElement(item, NS + "Code").text = str(row["Item"])
        etree.SubElement(item, NS + "When").text = row["When"].isoformat()
        etree.SubElement(item, NS + "Details", Code=row["Group"])
        if "Date" in row:
            etree.SubElement(item, NS + "Date").text = row["Date"].isoformat()
    return etree.tostring(order, encoding="unicode")


def identify(rows):
    groups = {}
    for row in rows:
        groups.setdefault(row["Group"], []).append(row)
    # The two main fixtures deliberately have these manually specified IDs.
    if rows and sorted(groups) != ["A", "B"]:
        raise ValueError("unexpected group IDs in the identification fixture")
    return {
        "single": [{"xml": xml_for(rows)}] if rows else [],
        "per_row": [
            {"source_row": ordinal, "xml": xml_for([row])}
            for ordinal, row in enumerate(rows, start=1)
        ],
        "by_group": [{"id": group, "xml": xml_for(groups[group])} for group in sorted(groups)],
    }


def compute():
    tables = load_fixtures()
    ids = list(enumerate(tables[PROBES + "ids.csv"], start=1))
    return {
        "kind": "data-to-xml-semantic-reference",
        "cases": {
            **{name: identify(tables["data/" + name]) for name in ORDERS},
            "empty.csv": identify(tables[PROBES + "empty.csv"]),
            "types-escaping.csv": {"single": [{"xml": xml_for(tables[PROBES + "types-escaping.csv"])}]},
        },
        "id_probe": {
            "a_items_in_source_order": [row["Item"] for _, row in ids if row["Group"] == "A"],
            "null_source_rows": [index for index, row in ids if row["Group"] is None],
            "empty_string_source_rows": [index for index, row in ids if row["Group"] == ""],
        },
    }


def datetime_content(value):
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    # XSD validates the syntax. Keep exact fractional digits separate from datetime's microseconds.
    fraction = re.search(r"\.([0-9]+)", value)
    if fraction is None:
        return datetime.fromisoformat(value).isoformat(), ""
    whole_seconds = value[:fraction.start()] + value[fraction.end():]
    return datetime.fromisoformat(whole_seconds).isoformat(), fraction[1].rstrip("0")


def parsed_content(document, schema):
    # Keep text on both sides of comments and processing instructions in one value.
    parser = etree.XMLParser(
        resolve_entities=False, no_network=True, remove_comments=True, remove_pis=True,
    )
    order = etree.fromstring(document.encode("utf-8"), parser)
    if order.getroottree().docinfo.doctype:
        raise ValueError("unexpected document type declaration")
    schema.assertValid(order)
    return [
        {
            "Item": int(item.findtext(NS + "Code")),
            "When": datetime_content(item.findtext(NS + "When")),
            "Group": item.find(NS + "Details").attrib["Code"],
            "Date": item.findtext(NS + "Date"),
            "Note": item.get("Note"),
        }
        for item in order
    ]


def comparable(reference, schema):
    # Compare XML content across prefixes and whitespace. Schema validation
    # covers full paths, namespaces and element order before comparing values.
    for modes in reference["cases"].values():
        for documents in modes.values():
            for record in documents:
                record["xml"] = parsed_content(record["xml"], schema)
    # JSON keeps booleans, integers and floating-point values distinct.
    return json.dumps(reference, sort_keys=True, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="validate and compare the semantic reference")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    try:
        computed = compute()
        schema_parser = etree.XMLParser(resolve_entities=False, no_network=True)
        schema = etree.XMLSchema(etree.parse(HERE / "data/order.xsd", schema_parser))
        if not args.check:
            generated = json.dumps(computed, ensure_ascii=False, indent=2)
            comparable(computed, schema)
            print(generated)
            return 0
        expected = json.loads(args.expected.read_text(encoding="utf-8"))
        if comparable(computed, schema) != comparable(expected, schema):
            raise ValueError("semantic reference differs from input data")
    except (AttributeError, KeyError, OSError, TypeError, ValueError, csv.Error, etree.LxmlError) as error:
        print(f"ORACLE_MISMATCH: {error}", file=sys.stderr)
        return 1
    print("DATA_TO_XML_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

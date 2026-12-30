#!/usr/bin/env python3
"""Compute the Stage 0 tabular reference from a synthetic Order XML fixture."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys
from xml.etree import ElementTree

HERE = Path(__file__).resolve().parent
NODE_TYPE = "imports.xml"
NAMESPACES = {"o": "urn:example:imports-xml:order"}
XSI_NIL = "{http://www.w3.org/2001/XMLSchema-instance}nil"
COLUMNS = [
    ("Order_id", "Order|@id", "string"),
    ("Order_PlacedAt", "Order|PlacedAt", "datetime"),
    ("Order_Billing_Code", "Order|Billing|Code", "string"),
    ("Order_Shipping_Code", "Order|Shipping|Code", "string"),
    ("Order_Item_Id", "Order|Item|Id", "integer"),
    ("Order_Item_Name", "Order|Item|Name", "string"),
    ("Order_Item_Amount", "Order|Item|Amount", "integer"),
]


def required_text(element, path):
    text = element.findtext(path, namespaces=NAMESPACES)
    if text is None:
        raise ValueError(f"missing element {path}")
    return text


def order_rows(source):
    order = ElementTree.parse(source).getroot()
    if order.tag != f"{{{NAMESPACES['o']}}}Order" or "id" not in order.attrib:
        raise ValueError("expected the qualified Order root with its id attribute")

    placed_at = datetime.fromisoformat(required_text(order, "o:PlacedAt").replace("Z", "+00:00"))
    if placed_at.tzinfo is not None:
        placed_at = placed_at.astimezone(timezone.utc).replace(tzinfo=None)
    parent = (
        order.attrib["id"],
        placed_at.isoformat(timespec="milliseconds"),
        required_text(order, "o:Billing/o:Code"),
        required_text(order, "o:Shipping/o:Code"),
    )
    column_names = [name for name, _, _ in COLUMNS]
    rows = []
    for item in order.findall("o:Item", NAMESPACES):
        name = item.find("o:Name", NAMESPACES)
        name_value = None
        if name is not None and name.get(XSI_NIL) not in ("true", "1"):
            name_value = name.text or ""
        values = (
            *parent,
            int(required_text(item, "o:Id")),
            name_value,
            int(required_text(item, "o:Amount")),
        )
        rows.append(dict(zip(column_names, values, strict=True)))
    if not rows:
        # Selected Order fields still produce a row when there is no Item.
        rows.append(dict(zip(column_names, (*parent, None, None, None), strict=True)))
    return rows


def expected_output(source):
    return {
        "package_path": "/own/imports-xml-draft.lgp",
        "nodes": [{"type": NODE_TYPE}],
        "outputs": [{
            "output_node_type": NODE_TYPE,
            "ordered": True,
            "column_order": "exact",
            "columns": [
                {"name": name, "label": label, "type": field_type}
                for name, label, field_type in COLUMNS
            ],
            "rows": order_rows(source),
        }],
    }


def changed_fixture(entries, manifest_path):
    node = HERE.parent
    data = HERE / "data"
    if data.is_symlink():
        raise ValueError("fixture directories must be local")
    inputs = {}
    for directory in (data, manifest_path.parent):
        for path in directory.iterdir():
            if path != manifest_path:
                inputs[path.relative_to(node).as_posix()] = path

    required = {"acceptance/data/orders.xml", "acceptance/data/schema.xsd"}
    if not isinstance(entries, list) or not required <= inputs.keys():
        raise ValueError("missing fixture inventory")
    paths = [entry["path"] for entry in entries]
    if len(paths) != len(inputs) or set(paths) != inputs.keys():
        raise ValueError("manifest must list each fixture exactly once")

    for entry in entries:
        name = entry["path"]
        path = inputs[name]
        if path.is_symlink() or not path.is_file():
            raise ValueError("fixtures must be regular files")
        content = path.read_bytes()
        size = entry["bytes"]
        if type(size) is not int or len(content) != size or sha256(content).hexdigest() != entry["sha256"]:
            return name
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--xml", type=Path, default=HERE / "data/orders.xml")
    parser.add_argument("--expected", type=Path, default=HERE / "expected.json")
    args = parser.parse_args()
    if args.check:
        # Verify the bundled inputs before parsing the default XML.
        manifest_path = HERE.parent / "fixtures/manifest.json"
        try:
            if manifest_path.parent.is_symlink() or manifest_path.is_symlink() or not manifest_path.is_file():
                raise ValueError("manifest must be a local regular file")
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest_columns = manifest["reference_output"]["columns"]
            changed = changed_fixture(manifest["files"], manifest_path)
        except (OSError, ValueError, KeyError, TypeError):
            print("IMPORTS_XML_ORACLE_MANIFEST_INVALID", file=sys.stderr)
            return 2
        if changed is not None:
            print(f"IMPORTS_XML_ORACLE_MANIFEST_MISMATCH: {changed}", file=sys.stderr)
            return 1

    try:
        computed = expected_output(args.xml)
    except (OSError, ElementTree.ParseError, ValueError):
        print("IMPORTS_XML_ORACLE_INPUT_INVALID", file=sys.stderr)
        return 2
    if not args.check:
        print(json.dumps(computed, ensure_ascii=False, indent=2, allow_nan=False))
        return 0

    try:
        expected = json.loads(args.expected.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        print("IMPORTS_XML_ORACLE_EXPECTED_INVALID", file=sys.stderr)
        return 2
    # Canonical serialization preserves array order and distinguishes 1, 1.0 and true.
    if json.dumps(computed, sort_keys=True) != json.dumps(expected, sort_keys=True):
        print("IMPORTS_XML_ORACLE_MISMATCH", file=sys.stderr)
        return 1

    if computed["outputs"][0]["columns"] != manifest_columns:
        print("IMPORTS_XML_ORACLE_MANIFEST_MISMATCH", file=sys.stderr)
        return 1

    print("IMPORTS_XML_ORACLE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Генерирует эталоны SOAP этапа 3 по независимому XML."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree


KIT = Path(__file__).resolve().parent
NODE_DIR = KIT.parent.parent
FIXTURES = NODE_DIR / "fixtures" / "stage3"
SOAP_NS = {"soap": "urn:loginom:fixture:soap"}
NODE_TYPE = "integration.soap_request"
CASES = {
    "primary-wsdl": "Сумма через основной WSDL",
    "reserve-wsdl": "Сумма через резервный WSDL",
    "xslt": "Сумма через XSLT",
    "labels-comments": "Сумма с описанием",
    "row-logging": "Сумма с журналом",
}
INPUT_TYPES = {"RequestId": "string", "Item": "integer"}
OUTPUT_TYPES = {"RequestID": "integer", "Total": "integer", "RequestId_1": "string"}


def expected(label, rows):
    return {
        "package_path": "{{PACKAGE_PATH}}",
        "nodes": [{"type": NODE_TYPE, "label": label}],
        "outputs": [{
            "output_node_type": NODE_TYPE,
            "output_node_label": label,
            "output_port": 0,
            "ordered": True,
            "column_order": "exact",
            "columns": [
                {"name": name, "type": kind, "label_any": True}
                for name, kind in OUTPUT_TYPES.items()
            ],
            "rows": rows,
        }],
    }


def manifest(files):
    entries = []
    for path, types in files.items():
        raw = path.read_bytes()
        raw.decode("utf-8")
        entries.append({
            "path": path.relative_to(NODE_DIR).as_posix(),
            "bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "encoding": "UTF-8",
            "bom": raw.startswith(b"\xef\xbb\xbf"),
            "null_marker": None,
            "types": types,
        })
    return {"files": entries}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true", help="Пересоздать expected.json и manifest.json")
    mode.add_argument("--check", action="store_true", help="Сравнить сгенерированные файлы побайтно")
    args = parser.parse_args()

    reference = FIXTURES / "sum-requests.xml"
    requests = ElementTree.parse(reference).findall("soap:Sum", SOAP_NS)
    if not requests:
        raise SystemExit(f"{reference.name}: нет запросов Sum")
    input_rows = []
    output_rows = []
    for index, request in enumerate(requests):
        request_id = request.findtext("soap:RequestId", namespaces=SOAP_NS)
        item, = request.findall("soap:Item", SOAP_NS)
        total = int(item.text)
        input_rows.append({"RequestId": request_id, "Item": str(total)})
        output_rows.append({"RequestID": index, "Total": total, "RequestId_1": request_id})

    files = {reference: INPUT_TYPES}
    for case in (*CASES, "soap12"):
        path = KIT / case / "data" / "requests.csv"
        with path.open(encoding="utf-8", newline="") as source:
            reader = csv.DictReader(source)
            if reader.fieldnames != list(INPUT_TYPES) or list(reader) != input_rows:
                raise SystemExit(f"{path.relative_to(NODE_DIR)}: CSV расходится с XML-эталоном")
        files[path] = INPUT_TYPES
    files[KIT / "xslt" / "data" / "identity.xslt"] = {}

    artifacts = {KIT / case / "expected.json": expected(label, output_rows) for case, label in CASES.items()}
    unexpected = set(KIT.glob("*/expected.json")) - artifacts.keys()
    if unexpected:
        names = ", ".join(sorted(path.relative_to(KIT).as_posix() for path in unexpected))
        raise SystemExit(f"Лишние эталоны: {names}")
    artifacts[FIXTURES / "manifest.json"] = manifest(files)
    for path, value in artifacts.items():
        content = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        if args.write:
            path.write_bytes(content)
        elif not path.is_file() or path.read_bytes() != content:
            raise SystemExit(f"{path.relative_to(NODE_DIR)}: байты расходятся с оракулом")
        print(f"{path.relative_to(NODE_DIR)}: OK")


if __name__ == "__main__":
    main()

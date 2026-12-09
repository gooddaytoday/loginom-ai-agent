#!/usr/bin/env python3
"""Generate SOAP acceptance tables and the input manifest from the CSV fixtures."""

import argparse
import csv
import hashlib
import json
from itertools import groupby
from pathlib import Path


ROOT = Path(__file__).resolve().parent
NODE_TYPE = "integration.soap_request"
NULL_MARKER = "?"


def column(name, kind):
    return {"name": name, "type": kind, "label_any": True}


def output(label, port, columns, rows):
    return {
        "output_node_type": NODE_TYPE,
        "output_node_label": label,
        "output_port": port,
        "column_order": "exact",
        "ordered": True,
        "columns": columns,
        "rows": rows,
    }


def expectations(positions, *, grouped):
    if grouped:
        label = "Сумма по заказам"
        id_field = "OrderId"
        id_column = column(id_field, "string")
        echo_field = "RequestId"
        requests = [(order, order, [item for _, item in members])
                    for order, members in groupby(positions, key=lambda row: row[0])]
    else:
        label = "Сумма по строкам"
        id_field = "RequestID"
        id_column = column(id_field, "integer")
        echo_field = "RequestId_1"
        requests = [(index, order, [item]) for index, (order, item) in enumerate(positions)]

    results, faults, diagnostic = [], [], []
    for request_id, order, items in requests:
        rejected = any(item < 0 for item in items)
        diagnostic.append({
            id_field: request_id,
            "ErrorCode": 5 if rejected else 0,
            "ErrorDesc": "Сервер вернул сообщение об ошибке" if rejected else "Нет ошибок",
        })
        if rejected:
            faults.append({id_field: request_id, "FaultName": "SumFault", "Code": "NEGATIVE_ITEM"})
        else:
            results.append({id_field: request_id, "Total": sum(items), echo_field: order})

    port_columns = [
        [column("Total", "integer"), column(echo_field, "string")],
        [column("FaultName", "string"), column("Code", "string")],
        [column("ErrorCode", "integer"), column("ErrorDesc", "string")],
    ]
    if grouped:
        result, fault, status = port_columns
        schema = [[result[0], id_column, result[1]], [*fault, id_column], [*status, id_column]]
    else:
        schema = [[id_column, *columns] for columns in port_columns]
    return package_expected([
        output(label, port, columns, rows)
        for port, (columns, rows) in enumerate(zip(schema, (results, faults, diagnostic)))
    ])


def package_expected(outputs):
    return {
        "package_path": "{{PACKAGE_PATH}}",
        "null_marker": NULL_MARKER,
        "nodes": [{"type": NODE_TYPE}],
        "outputs": outputs,
    }


def read_fixture(filename, schema):
    path = ROOT / "data" / filename
    raw = path.read_bytes()
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != list(schema):
            raise ValueError(f"Unexpected schema in {filename}")
        rows = list(reader)
    return rows, {
        "path": str(path.relative_to(ROOT)),
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "rows": len(rows),
        "columns": [{"name": name, "label": name, "type": kind} for name, kind in schema.items()],
    }


def generate():
    items, items_manifest = read_fixture("items.csv", {"OrderId": "string", "Item": "integer"})
    positions = [(row["OrderId"], int(row["Item"])) for row in items]
    dates, dates_manifest = read_fixture("dates.csv", {
        "RequestId": "string",
        "Name": "string",
        "Date": "datetime",
        "DateTime": "datetime",
    })
    date_echo = output(
        "Даты доставки", 0,
        [column("RequestID", "integer"), column("RequestId_1", "string")],
        [{"RequestID": index, "RequestId_1": row["RequestId"]} for index, row in enumerate(dates)],
    )
    manifest = {
        "encoding": "UTF-8",
        "bom": False,
        "newline": "LF",
        "delimiter": ",",
        "header": True,
        "null_marker": NULL_MARKER,
        "nulls_present": False,
        "empty_string": '""',
        "decimal": ".",
        "files": [items_manifest, dates_manifest],
    }
    return {
        "expected.json": expectations(positions, grouped=False),
        "expected-groups.json": expectations(positions, grouped=True),
        "expected-dates.json": package_expected([date_echo]),
        "fixtures/manifest.json": manifest,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--write", action="store_true")
    modes.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for name, value in generate().items():
        path = ROOT / name
        content = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
        elif path.read_text(encoding="utf-8") != content:
            raise SystemExit("STALE: " + name)


if __name__ == "__main__":
    main()

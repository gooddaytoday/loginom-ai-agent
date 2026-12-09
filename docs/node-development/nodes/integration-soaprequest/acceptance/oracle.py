"""Generate the proposed SOAP acceptance expectations from the input CSV."""

import argparse
import csv
import json
from itertools import groupby
from pathlib import Path


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
NODE_TYPE = "integration.soap_request"


def column(name, kind):
    return {"name": name, "type": kind, "label_any": True}


REQUEST_ID = column("RequestID", "integer")
ORDER_ID = column("OrderId", "integer")
RESULT_COLUMNS = [
    column("Group", "integer"),
    column("Total", "integer"),
    column("Count", "integer"),
    {**column("Mean", "real"), "tolerance": {"abs": 1e-12, "rel": 1e-12}},
    column("Note", "string"),
]
FAULT_COLUMNS = [
    column("FaultName", "string"), column("faultcode", "string"),
    column("faultstring", "string"), ORDER_ID,
]
DIAGNOSTIC_COLUMNS = [column("ErrorCode", "integer"), column("ErrorDesc", "string"), ORDER_ID]


def summarize(requests, id_field):
    results, faults, diagnostic = [], [], []
    for request_id, group, items in requests:
        rejected = any(item < 0 for item in items)
        diagnostic.append({
            "ErrorCode": 5 if rejected else 0,
            "ErrorDesc": "Сервер вернул сообщение об ошибке" if rejected else "Нет ошибок",
            id_field: request_id,
        })
        if rejected:
            faults.append({
                "FaultName": None,
                "faultcode": "soap:Client",
                "faultstring": "Item must be nonnegative",
                id_field: request_id,
            })
            continue
        total = sum(items)
        results.append({
            id_field: request_id,
            "Group": group,
            "Total": total,
            "Count": len(items),
            "Mean": total / len(items),
            "Note": None if group == 2 else "",
        })
    return results, faults, diagnostic


def output(label, port, columns, rows, ordered=False):
    return {
        "output_node_type": NODE_TYPE,
        "output_node_label": label,
        "output_port": port,
        "column_order": "exact",
        "ordered": ordered,
        "columns": columns,
        "rows": rows,
    }


def expectations():
    with (FIXTURES / "items.csv").open(encoding="utf-8", newline="") as stream:
        items = [(int(row["OrderId"]), int(row["Item"])) for row in csv.DictReader(stream)]

    individual = summarize(
        ((index, group, [item]) for index, (group, item) in enumerate(items)), "RequestID"
    )
    grouped = summarize(
        ((group, group, [item for _, item in members])
         for group, members in groupby(items, key=lambda row: row[0])),
        "OrderId",
    )

    return {
        "package_path": "{{PACKAGE_PATH}}",
        "null_marker": "?",
        "nodes": [
            {"type": "imports.text"},
            {"type": "exports.text"},
            {"type": NODE_TYPE},
        ],
        "outputs": [
            {
                "output_node_type": "export_input",
                "header": True,
                "column_order": "exact",
                "ordered": False,
                "columns": [*RESULT_COLUMNS, ORDER_ID],
                "rows": grouped[0],
            },
            output("По строкам", 0, [REQUEST_ID, *RESULT_COLUMNS], individual[0]),
            output("По группам", 1, FAULT_COLUMNS, grouped[1]),
            output("По группам", 2, DIAGNOSTIC_COLUMNS, grouped[2]),
            output("Без входа", 0, [REQUEST_ID, column("Status", "string")],
                   [{"RequestID": 0, "Status": "OK"}], ordered=True),
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    path = Path(__file__).with_name("expected.json")
    content = json.dumps(expectations(), ensure_ascii=False, indent=2) + "\n"
    if args.write:
        path.write_text(content, encoding="utf-8")
    elif path.read_text(encoding="utf-8") != content:
        raise SystemExit("expected.json differs from the fixture oracle")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Compare the Studio Data Quality summary to an independent CSV count."""

import csv
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s06-data-quality"
PACKAGE = "data_quality.lgp"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
TOOL = "dock_visualizer_data_quality"


def fixture_summary():
    with (FIXTURES / "quality_sample.csv").open(encoding="utf-8", newline="") as source:
        header, *rows = csv.reader(source)
    with zipfile.ZipFile(FIXTURES / PACKAGE) as archive:
        unit = ET.fromstring(archive.read("Unit_0/Unit.xml"))
    node = unit.find("./WorkFlow/Nodes/Item")
    complete_rows = sum(len(row) == len(header) and all(cell.strip() for cell in row) for row in rows)
    completeness = f"{100 * complete_rows / len(rows):.2f}%".replace(".", ",")
    return node.attrib["Guid"], sorted(header), len(rows), completeness


def card_key(out):
    return tuple(out.get(key) for key in ("document_id", "workflow_id", "node_id", "output_port", "view_guid"))


def ready(out):
    return out.get("ready") is True and out.get("calculating") is False


def check_case(events, package_path):
    node_id, columns, row_count, completeness = fixture_summary()
    card = None
    summary = {}
    for _, inputs, out in oc.prepared_smoke_outputs(events, package_path, TOOL):
        if (str(out.get("node_id")).strip("{}").lower() != node_id.lower()
                or out.get("output_port") != "Output_Data-0"):
            continue
        action = inputs["action"]
        if action == "calculate" or action == "configure" and inputs.get("calculate", True) is True:
            card = card_key(out) if ready(out) and out.get("view_guid") else None
            summary = {}
        elif action == "read" and card == card_key(out) and out.get("active_tab") == "summary":
            summary = out
    dataset = summary.get("dataset") or {}
    fields = summary.get("fields")
    field_names = sorted(str(row.get("name")) for row in fields
                         if isinstance(row, dict) and row.get("selected") is True) if isinstance(fields, list) else []
    return [
        oc.make_check("summary-read", bool(card) and ready(summary), "Calculated card and separate summary read on the fixture port"),
        oc.make_check("dataset-size", dataset.get("rows") == str(row_count) and dataset.get("columns") == str(len(columns)),
                      f"Expected {row_count} rows and {len(columns)} columns from CSV"),
        oc.make_check("complete-records", dataset.get("full_records") == completeness,
                      f"Expected {completeness} complete records from CSV"),
        oc.make_check("selected-fields", field_names == columns and summary.get("fields_total") == len(columns)
                      and summary.get("fields_truncated") is False, "All CSV columns are present and selected"),
    ]


def evaluate(**kwargs):
    return oc.evaluate_smoke_case(TASK_ID, FIXTURES, PACKAGE, check_case, **kwargs)


if __name__ == "__main__":
    raise SystemExit(oc.run_smoke_oracle(evaluate))

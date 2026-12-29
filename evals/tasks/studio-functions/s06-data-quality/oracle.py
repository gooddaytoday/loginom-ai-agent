#!/usr/bin/env python3
"""Compare the Studio Data Quality summary to an independent CSV count."""

import csv
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s06-data-quality"
PACKAGE = "data_quality.lgp"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
TOOL = "dock_visualizer_data_quality"

METRIC_LABEL = re.compile(
    r"\b(?:(?:количество|число|number of)[^\S\n]+)?(?:"
    r"(?P<share>(?:доля|процент)[^\S\n]+полных записей|completeness|(?:share|percentage) of complete records)"
    r"|(?P<complete>полных записей|полная запись|полные записи|complete (?:records?|rows?))"
    r"|(?P<rows>строк[аиу]?|запис(?:ь|и|ей)|rows?|records?)"
    r"|(?P<columns>пол(?:е|я|ей)|столб(?:ец|ца|цов)|fields?|columns?))\b",
    re.IGNORECASE,
)
SPACE = r"[^\S\n]"
NUMBER = r"[+-]?\d+(?:[.,]\d+)?"
RATIO = rf"(?:{SPACE}+(?:из|of|out of){SPACE}+(?P<total>{NUMBER}))?"
COUNT = rf"(?P<value>{NUMBER}){RATIO}"
LABEL_SEPARATOR = rf"{SPACE}*(?:[:=|—–]|-(?={SPACE})){SPACE}*"
COUNT_END = rf"(?!\w|[.,]\d|{SPACE}*%)"
COUNT_AFTER_LABEL = re.compile(rf"{LABEL_SEPARATOR}{COUNT}{COUNT_END}", re.IGNORECASE)
COUNT_BEFORE = re.compile(rf"(?<![\w.,+-]){COUNT}{SPACE}+$", re.IGNORECASE)
COUNT_AFTER_SPACE = re.compile(rf"{SPACE}+{COUNT}{COUNT_END}", re.IGNORECASE)
COUNT_AFTER_PERCENT = re.compile(
    rf"(?:{LABEL_SEPARATOR}|{SPACE}+){NUMBER}{SPACE}*%{SPACE}*\({SPACE}*{COUNT}{SPACE}*\)",
    re.IGNORECASE,
)
PERCENT = re.compile(rf"(?<![\w.,+-])({NUMBER}){SPACE}*%")


def fixture_summary():
    with (FIXTURES / "quality_sample.csv").open(encoding="utf-8", newline="") as source:
        header, *rows = csv.reader(source)
    with zipfile.ZipFile(FIXTURES / PACKAGE) as archive:
        unit = ET.fromstring(archive.read("Unit_0/Unit.xml"))
    node = unit.find("./WorkFlow/Nodes/Item")
    complete_rows = sum(len(row) == len(header) and all(cell.strip() for cell in row) for row in rows)
    completeness = f"{100 * complete_rows / len(rows):.2f}%".replace(".", ",")
    return node.attrib["Guid"], sorted(header), len(rows), complete_rows, completeness


def card_key(out):
    return tuple(out.get(key) for key in ("document_id", "workflow_id", "node_id", "output_port", "view_guid"))


def ready(out):
    return out.get("ready") is True and out.get("calculating") is False


def report_matches(text, columns, row_count, complete_rows, completeness):
    text = text.translate(str.maketrans("", "", "*`"))
    expected = {"rows": row_count, "columns": len(columns), "complete": complete_rows}
    reported = {metric: set() for metric in expected}
    for label in METRIC_LABEL.finditer(text):
        metric = label.lastgroup
        if metric == "share":
            continue
        after = text[label.end():]
        count = (COUNT_AFTER_LABEL.match(after) or COUNT_BEFORE.search(text[:label.start()])
                 or COUNT_AFTER_SPACE.match(after))
        if count is None and metric == "complete":
            count = COUNT_AFTER_PERCENT.match(after)
        if count is None:
            continue
        reported[metric].add(Decimal(count["value"].replace(",", ".")))
        if count["total"] is not None:
            reported["rows"].add(Decimal(count["total"].replace(",", ".")))
    percentages = {Decimal(value.replace(",", ".")) for value in PERCENT.findall(text)}
    return (
        all(reported[metric] == {value} for metric, value in expected.items())
        and percentages == {Decimal(completeness.removesuffix("%").replace(",", "."))}
        and all(re.search(rf"\b{re.escape(column)}\b", text) for column in columns)
    )


def check_case(events, package_path):
    node_id, columns, row_count, complete_rows, completeness = fixture_summary()
    card = None
    summary = {}
    for _, inputs, out in oc.prepared_smoke_outputs(events, package_path, TOOL, require_action=False):
        if any(
            str(source.get("node_id")).strip("{}").lower() != node_id.lower()
            or source.get("output_port") != "Output_Data-0"
            for source in (inputs, out)
        ):
            continue
        if "view_guid" in inputs and (
            str(inputs["view_guid"]).strip("{}").lower() != str(out.get("view_guid")).strip("{}").lower()
        ):
            continue
        action = inputs["action"]
        reply_card = card_key(out)
        if action == "configure":
            discarded = inputs.get("discard_dialog") is True
            if discarded or inputs.get("calculate") is False:
                selection_changed = any(inputs.get(key) for key in (
                    "selected_fields", "select_fields", "deselect_fields", "select_all", "deselect_all",
                ))
                if card == reply_card and (not discarded or selection_changed):
                    card = None
                    summary = {}
                continue
        if action in {"calculate", "configure"}:
            card = reply_card if ready(out) and out.get("view_guid") else None
            summary = {}
        elif action == "read" and card == reply_card and out.get("active_tab") == "summary":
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
        oc.make_check("final-report",
                      report_matches(events["final_text"], columns, row_count, complete_rows, completeness),
                      "Final answer reports the CSV counts, completeness and field names consistently"),
    ]


def evaluate(**kwargs):
    return oc.evaluate_smoke_case(TASK_ID, FIXTURES, PACKAGE, check_case, **kwargs)


if __name__ == "__main__":
    raise SystemExit(oc.run_smoke_oracle(evaluate))

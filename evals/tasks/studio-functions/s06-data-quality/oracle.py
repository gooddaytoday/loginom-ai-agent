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

SPACE = r"[^\S\n]"
NUMBER = r"[+-]?\d+(?:[.,]\d+)?"
COUNT_END = rf"(?!\w|[.,]\d|{SPACE}*%)"
METRIC_PREFIX = rf"(?:(?:количество|число|number of){SPACE}+)?"
ROW_LABEL = r"строк[аиу]?|запис(?:ь|и|ей)|rows?|records?"
COLUMN_LABEL = r"пол(?:е|я|ей)|столб(?:ец|ца|цов)|fields?|columns?"
INCOMPLETE_LABEL = rf"(?:неполн\w*|пропущен\w*|incomplete|missing){SPACE}+(?:{ROW_LABEL})"
SHARE_LABEL = rf"(?:доля|процент){SPACE}+полных записей|completeness|(?:share|percentage) of complete records"
COMPLETE_LABEL = r"полных (?:записей|строк)|полная запись|полные (?:записи|строки)|complete (?:records?|rows?)"
RATIO_CONNECTOR = rf"(?:из|of|out{SPACE}+of)"
INCOMPLETE_SHARE_LABEL = rf"(?:доля|процент|(?:share|percentage)(?:{SPACE}+of)?){SPACE}+(?:{INCOMPLETE_LABEL})"
METRIC_CLAUSE_VALUE = (
    rf"(?={SPACE}*(?:[:=—–]|-(?={SPACE})"
    rf"|\({SPACE}*{NUMBER}(?:{SPACE}+{RATIO_CONNECTOR}{SPACE}+{NUMBER})?{SPACE}*\))"
    rf"|{SPACE}+{NUMBER}{COUNT_END})"
)
CLAUSE_START = (
    rf"(?:то{SPACE}+есть\b|(?:всего|total)\b{METRIC_CLAUSE_VALUE}"
    rf"|(?:(?:всего|total){SPACE}+)?{METRIC_PREFIX}(?:"
    rf"(?:{INCOMPLETE_SHARE_LABEL}|{INCOMPLETE_LABEL}|{SHARE_LABEL})\b"
    rf"(?:{METRIC_CLAUSE_VALUE}|(?={SPACE}+{NUMBER}{SPACE}*%))"
    rf"|(?:{COMPLETE_LABEL}|{ROW_LABEL}|{COLUMN_LABEL})\b{METRIC_CLAUSE_VALUE}))"
)
# Commas in a field list continue the qualifier. Leave report clauses for their own checks.
QUALIFIER_COMMA = rf",{SPACE}*(?!{CLAUSE_START})"
QUALIFIER_WORD = rf"(?!{CLAUSE_START}|{RATIO_CONNECTOR}\b)[^\s|:=()—–,\d.]+"
COMPLETE_WITH_QUALIFIER = (
    rf"(?:{COMPLETE_LABEL})\b"
    rf"(?:{SPACE}*(?:[—–-]{SPACE}*без пропусков(?:(?:{SPACE}+|{QUALIFIER_COMMA}){QUALIFIER_WORD})*"
    r"|\(без пропусков[^)\n\d]*\)))?"
)
METRIC_LABEL = re.compile(
    rf"\b{METRIC_PREFIX}(?:"
    rf"(?P<incomplete>{INCOMPLETE_LABEL})"
    rf"|(?P<share>{SHARE_LABEL})"
    rf"|(?P<complete>{COMPLETE_WITH_QUALIFIER})"
    rf"|(?P<rows>{ROW_LABEL})"
    rf"|(?P<columns>{COLUMN_LABEL}))(?!\w)",
    re.IGNORECASE,
)
NEXT_METRIC = re.compile(
    rf"{SPACE}+{METRIC_PREFIX}(?:"
    rf"(?P<incomplete>{INCOMPLETE_LABEL})"
    rf"|(?P<complete>{COMPLETE_WITH_QUALIFIER})"
    rf"|(?P<rows>{ROW_LABEL})"
    rf"|(?P<columns>{COLUMN_LABEL}))(?!\w)",
    re.IGNORECASE,
)
RATIO_TOTAL = rf"{RATIO_CONNECTOR}{SPACE}+(?P<total>{NUMBER})"
RATIO = rf"{SPACE}+{RATIO_TOTAL}"
COUNT = rf"(?P<value>{NUMBER})(?:{RATIO})?"
LABEL_SEPARATOR = rf"{SPACE}*(?:[:=|—–]|-(?={SPACE})){SPACE}*"
RATIO_AFTER_LABEL = re.compile(rf"{RATIO}{COUNT_END}", re.IGNORECASE)
RATIO_AFTER_QUALITY_LABEL = re.compile(rf"(?:{SPACE}+|{SPACE}*,{SPACE}*){RATIO_TOTAL}{COUNT_END}", re.IGNORECASE)
COUNT_AFTER_LABEL = re.compile(rf"{LABEL_SEPARATOR}{COUNT}{COUNT_END}", re.IGNORECASE)
COUNT_BEFORE = re.compile(rf"(?<![\w.,+-]){COUNT}{SPACE}+$", re.IGNORECASE)
COUNT_AFTER_SPACE = re.compile(rf"{SPACE}+{COUNT}{COUNT_END}", re.IGNORECASE)
COUNT_IN_PARENS = re.compile(rf"{SPACE}*\({SPACE}*{COUNT}{SPACE}*\)", re.IGNORECASE)
COUNT_AFTER_PERCENT = re.compile(
    rf"(?:{LABEL_SEPARATOR}|{SPACE}+){NUMBER}{SPACE}*%{SPACE}*\({SPACE}*{COUNT}{SPACE}*\)",
    re.IGNORECASE,
)
PERCENT_OF = re.compile(rf"(?<![\w.,+-]){NUMBER}{SPACE}*%{SPACE}+(?:от|of){SPACE}+\Z", re.IGNORECASE)
PERCENT_AFTER_LABEL = re.compile(rf"(?:{LABEL_SEPARATOR}|{SPACE}+)({NUMBER}){SPACE}*%")
PERCENT_AFTER_COUNT = re.compile(rf"{SPACE}*\({SPACE}*({NUMBER}){SPACE}*%{SPACE}*\)")
PERCENT_AFTER_CONNECTOR = re.compile(
    rf"{SPACE}*(?:,{SPACE}*то{SPACE}+есть|[:=—–]){SPACE}*({NUMBER}){SPACE}*%",
    re.IGNORECASE,
)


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


def has_following_value(text, pos, cache):
    trail = []
    cur = pos
    while True:
        if cur in cache:
            result = cache[cur]
            break
        trail.append(cur)
        if (
            COUNT_IN_PARENS.match(text, cur)
            or COUNT_AFTER_PERCENT.match(text, cur)
            or PERCENT_AFTER_LABEL.match(text, cur)
        ):
            result = True
            break
        count = COUNT_AFTER_LABEL.match(text, cur) or COUNT_AFTER_SPACE.match(text, cur)
        next_metric = NEXT_METRIC.match(text, count.end()) if count and count["total"] is None else None
        if not next_metric:
            result = count is not None
            break
        cur = next_metric.end()

    for trail_pos in trail:
        cache[trail_pos] = result
    return result


def report_matches(text, columns, row_count, complete_rows, completeness):
    text = text.translate(str.maketrans("", "", "*`"))
    expected = {"rows": row_count, "columns": len(columns), "complete": complete_rows}
    reported = {metric: set() for metric in (*expected, "incomplete")}
    percentages = {"complete": set(), "incomplete": set()}
    consumed_end = 0
    prev_label_end = 0
    following_value_cache = {}
    for label in METRIC_LABEL.finditer(text):
        metric = label.lastgroup
        end = label.end()
        share_metric = "complete" if metric == "share" else metric
        percent_after_label = PERCENT_AFTER_LABEL.match(text, end) if share_metric in percentages else None
        if percent_after_label:
            percentages[share_metric].add(Decimal(percent_after_label[1].replace(",", ".")))
        if metric not in reported:
            consumed_end = max(consumed_end, percent_after_label.end() if percent_after_label else end)
            prev_label_end = end
            continue
        after = COUNT_AFTER_LABEL.match(text, end)
        before = COUNT_BEFORE.search(text, consumed_end, label.start())
        percent_of_end = 0
        keep_unconsumed = False
        if after and after["total"] is None:
            # A count can belong to the next label if that label has no value of its own.
            is_dash = after[0].lstrip().startswith(("—", "–", "-"))
            next_metric = NEXT_METRIC.match(text, after.end())
            if next_metric and not has_following_value(text, next_metric.end(), following_value_cache):
                if is_dash or next_metric.lastgroup == metric:
                    after = None
                else:
                    # Adjacent different labels can both claim the count, exposing a contradiction.
                    keep_unconsumed = len(next_metric[0]) - len(next_metric[0].lstrip()) == 1
            elif is_dash and metric == "rows" and before and PERCENT_OF.search(text, prev_label_end, before.start()):
                percent_of_end = after.end()
                after = None
        after_space = None
        if after is None and before is None:
            after_space = COUNT_AFTER_SPACE.match(text, end)
            if after_space and after_space["total"] is None:
                next_metric = NEXT_METRIC.match(text, after_space.end())
                if next_metric and not has_following_value(text, next_metric.end(), following_value_cache):
                    if next_metric.lastgroup == metric:
                        after_space = None
                    else:
                        keep_unconsumed = len(next_metric[0]) - len(next_metric[0].lstrip()) == 1
        count = after or before or after_space or COUNT_IN_PARENS.match(text, end)
        if count is None and metric in percentages:
            count = COUNT_AFTER_PERCENT.match(text, end)
        if count is None:
            percent = None
            if metric in percentages:
                percent = PERCENT_AFTER_COUNT.match(text, end) or PERCENT_AFTER_CONNECTOR.match(text, end)
                if percent:
                    percentages[metric].add(Decimal(percent[1].replace(",", ".")))
            consumed_end = max(
                consumed_end,
                percent_after_label.end() if percent_after_label else end,
                percent.end() if percent else 0,
            )
            prev_label_end = end
            continue
        counts = (before, after) if before and after else (count,)
        for match in counts:
            reported[metric].add(Decimal(match["value"].replace(",", ".")))
            if match["total"] is not None:
                reported["rows"].add(Decimal(match["total"].replace(",", ".")))
        after_count = max(end, count.end())
        if count.re is COUNT_BEFORE:
            # A comma after a dataset dimension can introduce the next dimension.
            ratio_pattern = RATIO_AFTER_QUALITY_LABEL if metric in percentages else RATIO_AFTER_LABEL
            ratio = ratio_pattern.match(text, end)
            if ratio:
                reported["rows"].add(Decimal(ratio["total"].replace(",", ".")))
                after_count = ratio.end()
        percent = None
        if metric in percentages:
            percent = (
                PERCENT_AFTER_COUNT.match(text, after_count) or PERCENT_AFTER_CONNECTOR.match(text, after_count)
            )
            if percent:
                percentages[metric].add(Decimal(percent[1].replace(",", ".")))
        consumed_end = max(
            consumed_end,
            percent_of_end,
            end if keep_unconsumed else after_count,
            percent.end() if percent else 0,
        )
        prev_label_end = end
    complete_share = Decimal(completeness.removesuffix("%").replace(",", "."))
    incomplete_counts = reported["incomplete"]
    incomplete_shares = percentages["incomplete"]
    return (
        all(reported[metric] == {value} for metric, value in expected.items())
        and percentages["complete"] == {complete_share}
        and (not incomplete_counts or incomplete_counts == {Decimal(row_count - complete_rows)})
        and (not incomplete_shares or incomplete_shares == {Decimal(100) - complete_share})
        and all(re.search(rf"\b{re.escape(column)}\b", text) for column in columns)
    )


def check_case(events, package_path):
    node_id, columns, row_count, complete_rows, completeness = fixture_summary()
    # Bind usable outputs to their exact calls while auditing calls without usable output too.
    prepared = {
        id(inputs): out
        for _, inputs, out in oc.prepared_smoke_outputs(events, package_path, TOOL, require_action=False)
        if all(
            str(source.get("node_id")).strip("{}").lower() == node_id.lower()
            and source.get("output_port") == "Output_Data-0"
            for source in (inputs, out)
        )
        and ("view_guid" not in inputs
             or str(inputs["view_guid"]).strip("{}").lower() == str(out.get("view_guid")).strip("{}").lower())
    }
    card = None
    summary = {}
    for call in oc.find_tool_calls(events, TOOL):
        inputs = call["input"]
        action = inputs.get("action")
        out = prepared.get(id(inputs))
        if action == "read":
            if out is not None and card == card_key(out) and (inputs["tab"] if inputs.get("tab") is not None else out.get("active_tab")) == "summary":
                summary = out
            continue
        if action in ("view", "inspect"):
            # Switching tabs or units, or inspecting the card, can have a UI effect and keep the calculation valid.
            if (out is not None and card == card_key(out) and ready(out)
                    and out.get("changed") is not True and out.get("summary_ready") is not False):
                continue
            card = None
            summary = {}
            continue
        receipt = call["receipt"] or {}
        if out is not None and action in ("calculate", "configure"):
            reply_card = card_key(out)
            if action == "calculate" or (inputs.get("discard_dialog") is not True and inputs.get("calculate") is not False):
                card = reply_card if ready(out) and out.get("view_guid") else None
                summary = {}
                continue
            if card == reply_card:
                fields = out.get("fields")
                deselects_fields = (
                    inputs.get("deselect_all") is True and not set(columns).issubset(inputs.get("select_fields") or ())
                ) or (
                    isinstance(fields, list)
                    and any(isinstance(field, dict) and field.get("selected") is False for field in fields)
                )
                if (ready(out) and receipt.get("effect_possible") is not True and out.get("changed") is not True
                        and out.get("summary_ready") is not False and not deselects_fields):
                    continue
                card = None
                summary = {}
                continue
        status = receipt.get("status")
        if (not oc.smoke_receipt_matches_call(call) or status in ("AMBIGUOUS", "FAILED")
                or (status != "NOT_APPLIED" and receipt.get("effect_possible") is not False)):
            card = None
            summary = {}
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

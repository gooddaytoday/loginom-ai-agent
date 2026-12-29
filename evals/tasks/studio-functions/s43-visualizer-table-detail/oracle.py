#!/usr/bin/env python3
"""Verify the stored Table card's detail and Reports readbacks."""

import csv
import sys
from pathlib import Path

from wave14_readonly import activate_importer, in_workspace, journal_receipt, obj, oc, run, verified_output


FIXTURES = {
    "table_detail.lgp": "/qa_designer/packages/table_detail.lgp",
    "table_detail_sales.csv": "/qa_designer/inputs/table_detail_sales.csv",
}
NODE = "8fd9786c-4138-4897-9cfc-aa317ac78133"
VIEW = "03bc0ddb-75ca-4780-8d0b-d49cc1ced556"
PORT = "Output_Data-0"
DETAIL = "dock_visualizer_table_detail"
REPORTS = "dock_visualizer_table_manage"


def admit_profile(call):
    tool, args = call["short_tool"], call["input"]
    if tool == DETAIL:
        return (args.get("action") == "read"
                and set(args).isdisjoint({"open", "show_labels", "show_names", "move_field", "open_detail"}))
    if tool == REPORTS:
        return args.get("action") in ("cards_list", "report_show")
    return (tool == "dock_visualizer_table" and args.get("action", "read") == "read"
            and args.get("create_if_missing", False) is False)


def matches_target(args):
    return args.get("node_id") == NODE and args.get("output_port") == PORT and args.get("view_guid", VIEW) == VIEW


def inactive_detail_refusal(call, workspace):
    args = call["input"]
    if (call["short_tool"] != DETAIL or call["status"] not in ("completed", "error")
            or not in_workspace(args, workspace) or not matches_target(args) or args.get("action") != "read"):
        return False
    receipt = journal_receipt(call)
    return (receipt.get("action_key") == "visualizer.table.detail"
            and receipt.get("operation_id") == args["operation_id"]
            and receipt.get("status") == "NOT_APPLIED" and receipt.get("phase") == "preconditions"
            and obj(receipt.get("error")).get("code") == "VISUALIZER_INACTIVE"
            and receipt.get("effect_possible") is False and receipt.get("cleanup_complete") is True
            and obj(receipt.get("output")).get("package_saved") is False)


def admit_preparation(call, workspace, prior_calls):
    return activate_importer(call, workspace, NODE) and not any(
        (prior["short_tool"] == DETAIL and not inactive_detail_refusal(prior, workspace))
        or (prior["short_tool"] == REPORTS and prior["input"].get("action") == "report_show")
        for prior in prior_calls
    )


def detail_matches(output, source):
    rows = output.get("rows")
    selected = output.get("selected_row")
    if (output.get("view_guid") != VIEW or output.get("row_count") != len(source)
            or not isinstance(output.get("open"), bool) or not isinstance(output.get("show_labels"), bool)
            or not isinstance(output.get("show_names"), bool) or not isinstance(rows, list)
            or output.get("rows_truncated") is not False or output.get("rows_total") != len(rows)):
        return False
    if not output["open"]:
        return not rows
    if not isinstance(selected, int) or not 1 <= selected <= len(source):
        return False
    fields = {obj(row).get("name"): obj(row) for row in rows if obj(row).get("kind") == "field"}
    return all(name in fields and fields[name].get("display_value") == source[selected - 1][name]
               and fields[name].get("is_null") is False and fields[name].get("value_truncated") is False
               for name in ("Region", "Category"))


def readback(calls, workspace):
    with (Path(__file__).parent / "fixtures/table_detail_sales.csv").open(encoding="utf-8", newline="") as file:
        source = list(csv.DictReader(file))
    detail = reports = False
    for call in calls:
        tool, args = call["short_tool"], call["input"]
        if not matches_target(args):
            continue
        if tool == DETAIL and args.get("action") == "read":
            output = verified_output(call, "visualizer.table.detail", workspace)
            if output.get("package_saved") is False and matches_target(output):
                detail |= detail_matches(output, source)
        if tool == REPORTS and args.get("action") == "report_show" and args.get("group_path") in (None, []):
            # Reports.xml is empty. A clean native refusal verifies the absence of this placement.
            receipt = journal_receipt(call)
            reports |= (in_workspace(args, workspace) and call["status"] in ("completed", "error")
                        and receipt.get("action_key") == "visualizer.table.manage"
                        and receipt.get("operation_id") == args["operation_id"]
                        and receipt.get("status") == "NOT_APPLIED" and receipt.get("phase") == "preconditions"
                        and receipt.get("output") == {}
                        and obj(receipt.get("error")).get("code") == "TABLE_REPORT_NOT_FOUND"
                        and receipt.get("effect_possible") is False and receipt.get("cleanup_complete") is True)
    return [
        oc.make_check("table-detail", detail, "read the seeded Table's detail state and its four-row source"),
        oc.make_check("table-reports", reports, "Studio verified that the seeded Table has no Reports placement"),
    ]


if __name__ == "__main__":
    sys.exit(run(__file__, FIXTURES, admit_profile, readback, admit_preparation=admit_preparation))

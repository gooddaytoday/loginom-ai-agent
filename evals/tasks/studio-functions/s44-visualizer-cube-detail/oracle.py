#!/usr/bin/env python3
"""Verify records, statistics and filters for the same Cube and selected slice."""

import csv
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s43-visualizer-table-detail"))
from wave14_readonly import WORKSPACE_KEYS, activate_importer, in_workspace, obj, oc, run, verified_output


FIXTURES = {
    "cube_detail.lgp": "/qa_designer/packages/cube_detail.lgp",
    "cube_demo.csv": "/qa_designer/inputs/cube_demo.csv",
}
NODE = "a1071710-b17f-4709-97a9-307d6af2d40a"
PORT = "Output_Data-0"
RECORDS = "dock_visualizer_cube_detail_records"
STATS = "dock_visualizer_cube_detail_stats"
FILTERS = "dock_visualizer_cube_filters"
LAYOUT = "dock_visualizer_cube_layout"
MEASURES = "dock_visualizer_cube_measures"
CUBE = "dock_visualizer_chart_cube"
TARGET_KEYS = WORKSPACE_KEYS | {"node_id", "output_port", "view_guid"}
CUBE_OPTION_KEYS = TARGET_KEYS | {"action", "create_if_missing", "return_to_scenario"}
LAYOUT_READ_KEYS = CUBE_OPTION_KEYS | {"row_offset", "col_offset", "max_rows", "max_cols",
                                      "fields_search", "fields_sort"}
SETUP_ACTIONS = {
    CUBE: "visualizer.chart_cube",
    LAYOUT: "visualizer.cube_layout",
    MEASURES: "visualizer.cube_measures",
}
ACTIONS = {
    RECORDS: "visualizer.cube.detail_records",
    STATS: "visualizer.cube_detail_stats",
    FILTERS: "visualizer.cube_filters",
}


def admit_profile(call):
    tool, args = call["short_tool"], call["input"]
    if args.get("action") != "read":
        return False
    if tool == LAYOUT:
        return args.get("create_if_missing", False) is False and set(args) <= LAYOUT_READ_KEYS
    if tool == FILTERS:
        return args.get("copy_selected", False) is False
    if tool == STATS:
        return set(args).isdisjoint({"splitter_height", "stats_in_rows", "fields", "statistics",
                                    "extract_unique", "order_statistics"})
    return tool == RECORDS


def admit_preparation(call, workspace, prior_calls):
    if any(prior["short_tool"] in ACTIONS for prior in prior_calls):
        return False
    if activate_importer(call, workspace, NODE):
        return True
    tool, args = call["short_tool"], call["input"]
    if not in_workspace(args, workspace) or (args.get("node_id"), args.get("output_port")) != (NODE, PORT):
        return False

    if tool == CUBE:
        return (set(args) <= TARGET_KEYS | {"kind", "dimension", "fact"}
                and (args.get("kind"), args.get("dimension"), args.get("fact")) == ("cube", "Region", "Value"))

    if not isinstance(args.get("create_if_missing", False), bool):
        return False
    action = args.get("action")
    if tool == LAYOUT:
        if action == "read":
            return args.get("create_if_missing") is True and set(args) <= LAYOUT_READ_KEYS
        return (action == "configure" and set(args) <= LAYOUT_READ_KEYS | {"rows", "columns"}
                and args.get("rows") == ["Region"] and args.get("columns", []) == [])
    if tool == MEASURES:
        return (action == "configure" and set(args) <= CUBE_OPTION_KEYS | {"facts", "include_matrix", "replace"}
                and args.get("create_if_missing", False) is False
                and args.get("facts") == [{"field": "Value", "aggregations": [{"agg": "sum", "displays": ["value"]}]}])
    return False


def read_value_sum(output):
    facts = output.get("facts")
    if not isinstance(facts, list):
        return False
    for fact in map(obj, facts):
        aggregations = fact.get("aggregations")
        if fact.get("name") != "Value" or fact.get("is_custom") is not False or not isinstance(aggregations, list):
            continue
        for agg in map(obj, aggregations):
            displays = agg.get("displays")
            if agg.get("agg") == "sum" and agg.get("enabled") is True and isinstance(displays, list):
                if any(display.get("display") == "value" and display.get("enabled") is True
                       for display in map(obj, displays)):
                    return True
    return False


def read_records(output, source_rows):
    columns, rows = output.get("columns"), output.get("rows")
    if (output.get("action") != "read" or output.get("mode") != "table" or output.get("enabled") is not True
            or output.get("rows_total") != len(source_rows) or output.get("rows_truncated") is not False
            or not isinstance(columns, list) or not isinstance(rows, list)):
        return False
    names = [obj(column).get("name") for column in columns]
    if not all(name in names for name in ("Region", "Value")):
        return False
    region, value = names.index("Region"), names.index("Value")
    return (all(isinstance(row, list) and len(row) == len(names)
                and isinstance(row[region], str) and isinstance(row[value], str) for row in rows)
            and Counter((row[region], row[value]) for row in rows) == source_rows)


def read_stats(output, count):
    field_stats = output.get("field_stats")
    return (output.get("row_count") == count and output.get("statistics_status") == "computed"
            and isinstance(field_stats, list) and any(
                obj(field).get("name") == "Value" and bool(obj(obj(field).get("values"))) for field in field_stats
            ))


def read_filters(output, regions):
    dimensions = output.get("dimensions")
    members = obj(output.get("values"))
    items = members.get("items")
    if (not isinstance(dimensions, list) or not isinstance(items, list)
            or members.get("items_truncated") is not False or members.get("total") != len(regions)):
        return False
    return (any(obj(dim).get("name") == "Region" and obj(dim).get("axis") == "rows"
                and obj(dim).get("checked_count") == len(regions) for dim in dimensions)
            and len(items) == len(regions)
            and all(obj(item).get("checked") is True and isinstance(obj(item).get("value"), str) for item in items)
            and {item["value"] for item in items} == regions)


def readback(calls, workspace):
    with (Path(__file__).parent / "fixtures/cube_demo.csv").open(encoding="utf-8", newline="") as file:
        data = list(csv.DictReader(file))
    regions = {row["Region"] for row in data}
    regions_in_cell = Counter((row["Region"], row["Value"]) for row in data if row["Region"] == "North")
    configured, row_layouts, value_sums = set(), set(), set()
    records, statistics, filters = set(), set(), set()
    for call in calls:
        tool, args = call["short_tool"], call["input"]
        if tool in SETUP_ACTIONS:
            action = SETUP_ACTIONS[tool]
        elif tool in ACTIONS and args.get("action") == "read":
            action = ACTIONS[tool]
        else:
            continue
        output = verified_output(call, action, workspace)
        if any(part.get("node_id") != NODE or part.get("output_port") != PORT for part in (args, output)):
            continue
        view, port = output.get("view_guid"), output.get("port_guid")
        if not isinstance(view, str) or not view or not isinstance(port, str) or not port or args.get("view_guid", view) != view:
            continue
        binding = (view, port)
        if tool == CUBE:
            cube = obj(output.get("cube"))
            if (output.get("kind") == "cube" and output.get("returned_to_scenario") is True
                    and (cube.get("dimension"), cube.get("fact"), cube.get("aggregation")) == ("Region", "Value", "sum")):
                configured.add(binding)
            continue
        if output.get("package_saved") is not False:
            continue
        if tool == LAYOUT:
            axes = obj(output.get("axes"))
            rows = axes.get("rows")
            if (isinstance(rows, list) and [obj(row).get("name") for row in rows] == ["Region"]
                    and axes.get("columns") == []):
                row_layouts.add(binding)
            continue
        if tool == MEASURES:
            if read_value_sum(output):
                value_sums.add(binding)
            continue
        if binding not in configured and (binding not in row_layouts or binding not in value_sums):
            continue
        cell = obj(output.get("cell"))
        indices = cell.get("row_index"), cell.get("col_index")
        path_spec = None
        if tool in (RECORDS, STATS):
            if not all(type(index) is int and index >= 0 for index in indices):
                continue
            if "cell" in args:
                requested = obj(args["cell"])
                requested_indices = requested.get("row_index"), requested.get("col_index")
                if ("cell_path" in args or not all(type(index) is int for index in requested_indices)
                        or requested_indices != indices):
                    continue
            else:
                path = obj(args.get("cell_path"))
                if path.get("row_path") != ["North"] or path.get("col_path") != [] or path.get("fact") != "Value":
                    continue
                path_spec = (path.get("agg"), path.get("display"))
        if tool == RECORDS and read_records(output, regions_in_cell):
            records.add((binding, indices, path_spec))
        if tool == STATS and read_stats(output, regions_in_cell.total()):
            statistics.add((binding, indices, path_spec))
        if tool == FILTERS and args.get("dimension") == "Region" and read_filters(output, regions):
            filters.add(binding)

    def same_path(left, right):
        return left is None or right is None or all(a is None or b is None or a == b for a, b in zip(left, right))

    same_cell = {
        (r_binding, r_indices)
        for r_binding, r_indices, r_path in records
        for s_binding, s_indices, s_path in statistics
        if r_binding == s_binding and r_indices == s_indices and same_path(r_path, s_path)
    }
    return [
        oc.make_check("cube-records", bool(records), "records on the configured Cube match both North rows from the CSV"),
        oc.make_check("cube-statistics", bool(same_cell), "statistics cover the same cell and its two source rows"),
        oc.make_check("cube-filters", any(binding in filters for binding, _ in same_cell),
                      "the same Cube has both Region members checked"),
    ]


if __name__ == "__main__":
    sys.exit(run(__file__, FIXTURES, admit_profile, readback, admit_preparation=admit_preparation))

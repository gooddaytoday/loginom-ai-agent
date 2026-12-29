#!/usr/bin/env python3
"""Verify records, statistics and filters for the same Cube and selected slice."""

import csv
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s43-visualizer-table-detail"))
from wave14_readonly import obj, oc, run, verified_output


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
ACTIONS = {
    RECORDS: "visualizer.cube.detail_records",
    STATS: "visualizer.cube.detail_stats",
    FILTERS: "visualizer.cube_filters",
}


def admit_profile(call):
    tool, args = call["short_tool"], call["input"]
    if args.get("action") != "read":
        return False
    if tool == FILTERS:
        return args.get("copy_selected", False) is False
    if tool == LAYOUT:
        return args.get("create_if_missing", False) is False
    if tool == STATS:
        return set(args).isdisjoint({"splitter_height", "stats_in_rows", "fields", "statistics",
                                    "extract_unique", "order_statistics"})
    return tool == RECORDS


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
    records, statistics, filters = set(), set(), set()
    for call in calls:
        tool, args = call["short_tool"], call["input"]
        if tool not in ACTIONS or args.get("action") != "read":
            continue
        output = verified_output(call, ACTIONS[tool], workspace)
        if (output.get("package_saved") is not False
                or any(part.get("node_id") != NODE or part.get("output_port") != PORT for part in (args, output))):
            continue
        view, port = output.get("view_guid"), output.get("port_guid")
        if not isinstance(view, str) or not view or not isinstance(port, str) or not port or args.get("view_guid", view) != view:
            continue
        binding = (view, port)
        cell = obj(output.get("cell"))
        indices = cell.get("row_index"), cell.get("col_index")
        if tool in (RECORDS, STATS):
            # The verified matrix addresses the North row and Value fact for both views.
            path = obj(args.get("cell_path"))
            if (path.get("row_path") != ["North"] or path.get("col_path") != []
                    or path.get("fact") != "Value" or not all(type(index) is int and index >= 0 for index in indices)):
                continue
        if tool == RECORDS and read_records(output, regions_in_cell):
            records.add((binding, indices))
        if tool == STATS and read_stats(output, regions_in_cell.total()):
            statistics.add((binding, indices))
        if tool == FILTERS and args.get("dimension") == "Region" and read_filters(output, regions):
            filters.add(binding)
    same_cell = records & statistics
    return [
        oc.make_check("cube-records", bool(records), "detail records match both North rows from the CSV"),
        oc.make_check("cube-statistics", bool(same_cell), "statistics cover the same cell and its two source rows"),
        oc.make_check("cube-filters", any(binding in filters for binding, _ in same_cell),
                      "the same Cube has both Region members checked"),
    ]


if __name__ == "__main__":
    sys.exit(run(__file__, FIXTURES, admit_profile, readback))

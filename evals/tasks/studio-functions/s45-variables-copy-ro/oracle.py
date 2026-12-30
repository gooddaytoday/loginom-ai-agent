#!/usr/bin/env python3
"""Verify the stored copy by reading both endpoints."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "s43-visualizer-table-detail"))
from wave14_readonly import obj, oc, run, verified_output


FIXTURES = {"variables_copy_ro.lgp": "/qa_designer/packages/variables_copy_ro.lgp"}
EXPECTED_TYPES = {"Region": "string", "Rate": "float"}
EXPECTED_CELLS = {
    3: {"Region": ("string", "Север"), "Rate": ("real", 0.125)},
    4: {"Region": ("string", "Урал"), "Rate": ("real", 0.125)},
}


def admit_profile(call):
    tool, args = call["short_tool"], call["input"]
    keys = {"operation_id", "document_id"}
    if tool == "dock_module_scenario_open":
        return args.get("module_label") == "Проверка" and set(args) <= {"operation_id", "module_label", "module_id"}
    if tool == "dock_package_variable_list":
        return set(args) <= keys | {"filter"}
    if tool == "dock_scenario_variable_read":
        return set(args) <= keys | {"workflow_id", "port", "names", "include_metadata"}
    return False


def readback(calls, workspace):
    inventory = False
    observed = {}
    for call in calls:
        tool, args = call["short_tool"], call["input"]
        if tool == "dock_package_variable_list" and "filter" not in args:
            output = verified_output(call, "package.variable.list", workspace, document_only=True)
            rows = output.get("rows")
            if isinstance(rows, list) and len(rows) == len(EXPECTED_TYPES):
                types = {row["name"]: row.get("type") for row in map(obj, rows) if isinstance(row.get("name"), str)}
                inventory = types == EXPECTED_TYPES and all(obj(row).get("is_null") is False for row in rows)
        if tool == "dock_scenario_variable_read":
            output = verified_output(call, "scenario.variable.read", workspace)
            port = args.get("port")
            rows = output.get("variables")
            names = args.get("names")
            if (type(port) is not int or port not in EXPECTED_CELLS or output.get("port") != port
                    or output.get("package_saved") is not False
                    or obj(call["receipt"]).get("effect_possible") is not False
                    or not isinstance(rows, list) or not isinstance(names, list)):
                continue
            requested = {item.casefold() for item in names if isinstance(item, str)}
            for row in map(obj, rows):
                name, cell = row.get("name"), obj(row.get("cell"))
                if (isinstance(name, str) and name.casefold() in requested and name in EXPECTED_CELLS[port]
                        and row.get("source_port") == port
                        and cell.get("is_null") is False):
                    observed[port, name] = (cell.get("type"), cell.get("value"))
    expected = {(port, name): cell for port, cells in EXPECTED_CELLS.items() for name, cell in cells.items()}
    return [
        oc.make_check("package-variables", inventory, "unfiltered Studio inventory contains Region and Rate with their expected types"),
        oc.make_check("copy-readback", observed == expected, "Rate matches at the package and user-variable ports; Region retains its distinct values"),
    ]


if __name__ == "__main__":
    sys.exit(run(__file__, FIXTURES, admit_profile, readback))

#!/usr/bin/env python3
"""Verify package-variable and wizard-table previews in the same Studio package."""

import sys

from readonly_oracle import guid, rows, run, verified_output

PACKAGE = "preview_structured_smoke.lgp"
VARIABLES_NODE = "6620f9de-e585-39c7-88a9-35255088ebb7"
PACKAGE_VARIABLES_PORT = "cdece2e4-848d-331b-96e0-b52a51909547"
JS_NODE = "1294fe25-d258-41b5-b9ee-43bfb5adc4fc"
COLUMNS = ["RowID", "Value"]
TABLE = [["1", "3"], ["2", "5"], ["3", "9"]]
PANEL = "dock_preview_panel"
STRUCTURED = "dock_preview_structured"
WIZARD = "dock_visualizer_table_wizard_preview"


def allows(tool, args):
    action = args.get("action")
    if tool == PANEL:
        return action in ("inspect", "open", "select_tab", "select_canvas", "inspect_port_menu") or (
            action == "set_placement" and args.get("placement") in ("close", "escape", "backdrop_click")
        )
    if tool == STRUCTURED:
        return action == "read"
    if tool == WIZARD:
        return action == "read" and args.get("allow_deactivate", False) is False
    if tool == "dock_preview_table":
        return action in ("read", "form_navigate", "form_search")
    return tool == "dock_scenario_preview" and args.get("pin", False) is False


def observations(calls):
    on_package_variables = False
    have_region = have_table = False
    for call, scope in calls:
        tool, args = call["short_tool"], call["input"]
        if tool in ("dock_prepare", "dock_module_scenario_open"):
            on_package_variables = have_region = have_table = False
        elif tool == PANEL:
            result = verified_output(call, "preview.panel", scope)
            on_package_variables = (
                result.get("state") == "ready" and result.get("active_port_kind") == "variables"
                and guid(result.get("active_node_id")) == VARIABLES_NODE
                and guid(result.get("active_port_guid")) == PACKAGE_VARIABLES_PORT
            )
        elif tool == "dock_scenario_preview":
            on_package_variables = False
        elif tool == STRUCTURED and on_package_variables and args.get("action") == "read":
            result = verified_output(call, "preview.structured", scope)
            if result.get("kind") == "variables":
                have_region |= any(
                    row.get("name") == "Region" and row.get("display_value") == "Север"
                    and row.get("is_null") is False and row.get("value_truncated") is False
                    for row in rows(result.get("rows"))
                )
        elif tool == WIZARD and allows(tool, args):
            result = verified_output(call, "visualizer.table.wizard_preview", scope)
            columns = [col.get("label") for col in rows(result.get("columns")) if col.get("visible") is True]
            have_table |= (
                guid(result.get("node_id")) == JS_NODE
                and result.get("returned_to_scenario") is True
                and result.get("wizard_open") is False and result.get("preview_open") is False
                and result.get("row_count") == len(TABLE) and result.get("rows") == TABLE and columns == COLUMNS
            )
            on_package_variables = False
        if have_region and have_table:
            yield {"region": "Север", "columns": COLUMNS, "rows": TABLE}
            return


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, allows, observations))

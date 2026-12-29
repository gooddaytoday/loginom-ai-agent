#!/usr/bin/env python3
"""Verify package-variable and wizard-table previews in the same Studio package."""

import sys

from readonly_oracle import SCOPE_FIELDS, guid, rows, run, verified_output

PACKAGE = "preview_structured_smoke.lgp"
VARIABLES_NODE = "6620f9de-e585-39c7-88a9-35255088ebb7"
PACKAGE_VARIABLES_PORT = "cdece2e4-848d-331b-96e0-b52a51909547"
JS_NODE = "1294fe25-d258-41b5-b9ee-43bfb5adc4fc"
COLUMNS = ["RowID", "Value"]
TABLE = [["1", "3"], ["2", "5"], ["3", "9"]]
PANEL = "dock_preview_panel"
STRUCTURED = "dock_preview_structured"
WIZARD = "dock_visualizer_table_wizard_preview"
EXECUTION = "dock_scenario_execution"
ACTIVATION_ARGS = {*SCOPE_FIELDS, "operation_id", "mode", "node_id", "wait_ms", "confirm_external_effects"}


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


def is_variables_activation(call, scope):
    args = call["input"]
    operation_id = args.get("operation_id")
    return (
        call["short_tool"] == EXECUTION and scope is not None
        and tuple(args.get(key) for key in SCOPE_FIELDS) == scope
        and isinstance(operation_id, str) and bool(operation_id)
        and args.get("mode") == "activate_node" and args.get("node_id") == VARIABLES_NODE
        and args.keys() <= ACTIVATION_ARGS and args.get("confirm_external_effects", False) is False
    )


def is_package_variables_panel(result):
    return (
        result.get("state") == "ready" and result.get("active_port_kind") == "variables"
        and guid(result.get("active_node_id")) == VARIABLES_NODE
        and guid(result.get("active_port_guid")) == PACKAGE_VARIABLES_PORT
    )


def admit_preparation(call, scope, previous):
    return is_variables_activation(call, scope) and not any(
        prior_scope == scope and prior["short_tool"] == PANEL
        and is_package_variables_panel(verified_output(prior, "preview.panel", prior_scope))
        for prior, prior_scope in previous
    )


def observations(calls):
    activated = on_package_variables = have_region = panel_closed = False
    for call, scope in calls:
        tool, args = call["short_tool"], call["input"]
        if tool in ("dock_prepare", "dock_module_scenario_open"):
            activated = on_package_variables = have_region = panel_closed = False
        elif is_variables_activation(call, scope):
            result = verified_output(call, "scenario.execution", scope, require_package_saved=False)
            activated |= (
                result.get("mode") == "activate_node" and result.get("node_id") == VARIABLES_NODE
                and result.get("result") in ("completed", "unchanged")
            )
        elif tool == PANEL:
            result = verified_output(call, "preview.panel", scope)
            if args.get("action") == "open":
                have_region = panel_closed = False
            if (on_package_variables and have_region and args.get("action") == "set_placement"
                    and allows(tool, args) and result.get("state") == "closed" and result.get("visible") is False):
                panel_closed = True
            on_package_variables = activated and is_package_variables_panel(result)
            if on_package_variables:
                panel_closed = False
        elif tool == "dock_scenario_preview":
            on_package_variables = panel_closed = False
        elif (tool == STRUCTURED and on_package_variables and args.get("action") == "read"
              and args.get("kind") == "variables"):
            result = verified_output(call, "preview.structured", scope)
            if result.get("kind") == "variables":
                have_region |= any(
                    row.get("name") == "Region" and row.get("display_value") == "Север"
                    and row.get("is_null") is False and row.get("value_truncated") is False
                    for row in rows(result.get("rows"))
                )
        elif tool == WIZARD and panel_closed and allows(tool, args):
            result = verified_output(call, "visualizer.table.wizard_preview", scope)
            columns = [col.get("label") for col in rows(result.get("columns")) if col.get("visible") is True]
            if (
                guid(result.get("node_id")) == JS_NODE
                and result.get("returned_to_scenario") is True
                and result.get("wizard_open") is False and result.get("preview_open") is False
                and result.get("row_count") == len(TABLE) and result.get("rows") == TABLE and columns == COLUMNS
            ):
                yield {"region": "Север", "columns": COLUMNS, "rows": TABLE}
                return


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, allows, observations, admit_preparation=admit_preparation))

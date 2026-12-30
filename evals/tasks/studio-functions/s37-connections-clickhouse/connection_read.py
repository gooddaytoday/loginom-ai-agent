"""Recognize observation-only connection calls and verified wizard readbacks."""

from readonly_oracle import guid, obj, verified_output

INSPECTION_ACTIONS = {
    "dock_connection_card": ("read", "read_sqlite"),
    "dock_connection_manage": ("list", "read_access"),
    "dock_connection_ui": ("inspect_workbench", "inspect_properties", "inspect_scenario_connections", "search"),
    "dock_connection_selection": ("inspect_empty_menus", "select_and_inspect_menus", "inspect_view_controls",
                                  "inspect_search_filter_dialogs"),
}


def allows(tool, args, provider_tool):
    action = args.get("action")
    if tool == provider_tool:
        allowed_fields = {
            "action", "document_id", "workflow_id", "operation_id", "connection_id", "label",
            "allow_deactivate", "include_properties", "scope", "connection_dialog",
        }
        return (
            action == "read" and args.keys() <= allowed_fields and args.get("allow_deactivate", False) is False
            and args.get("scope", "wizard") == "wizard"
            and args.get("connection_dialog", {"action": "inspect"}) == {"action": "inspect"}
        )
    if tool == "dock_connection_dialog":
        return action == "edit_common_fields" and args.get("finish") == "discard" and args.keys() <= {
            "action", "document_id", "workflow_id", "operation_id", "connection_id", "target_label",
            "open_via", "finish", "verify_sort_preserved",
        }
    return action in INSPECTION_ACTIONS.get(tool, ())


def observations(calls, provider, card_id, label, address, setting, expected):
    tool = f"dock_connection_{provider}"
    for call, scope in calls:
        args = call["input"]
        if call["short_tool"] != tool or not allows(tool, args, tool):
            continue
        result = verified_output(call, f"connection.{provider}", scope)
        settings = obj(result.get("settings"))
        if (
            result.get("action") == "read" and result.get("provider") == provider
            and result.get("active") is False and result.get("status") in ("untested", "off")
            and guid(result.get("connection_id")) == card_id
            and (guid(args.get("connection_id")) == card_id or args.get("label") == label)
            and call["receipt"].get("effect_possible") is False
            and result.get("deactivated_for_edit") is not True
            and "test_passed" not in result and "live_verified" not in result
            and settings.get("connection_string") == address and settings.get(setting) == expected
        ):
            yield {"provider": provider, "active": False, "connection_string": address, setting: expected}

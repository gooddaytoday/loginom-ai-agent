#!/usr/bin/env python3
"""Verify the SQLite card's selection against the Studio menu readback."""

from pathlib import Path
import sys
import zipfile
from xml.etree import ElementTree as ET

from readonly import guid, obj, run, verified

PACKAGE = "sqlite_connections.lgp"
with zipfile.ZipFile(Path(__file__).parent / "fixtures" / PACKAGE) as archive:
    card = ET.fromstring(archive.read("Unit_0/Unit.xml")).find("./Connections/Nodes/Item")
CARD_ID = card.attrib["Guid"]


def case_allows(call):
    tool, args = call["short_tool"], call["input"]
    action = args.get("action")
    if tool == "dock_connection_selection":
        if action in ("inspect_empty_menus", "select_and_inspect_menus", "inspect_view_controls",
                      "inspect_search_filter_dialogs"):
            return True
        if action == "preview_delete_prompt":
            receipt = obj(call["receipt"])
            output = obj(receipt.get("output"))
            return (receipt.get("effect_possible") is False
                    and (receipt.get("status") != "SUCCEEDED" or (
                        output.get("confirmed") is False and output.get("deleted") is False
                        and output.get("inventory_preserved") is True
                    )))
    if tool == "dock_connection_ui":
        return action in ("inspect_workbench", "inspect_properties", "inspect_scenario_connections",
                          "configure_view", "search", "filter")
    if tool == "dock_connection_card":
        return action in ("read", "read_sqlite", "cancel_sqlite")
    if tool == "dock_connection_manage":
        return action in ("list", "read_access")
    if tool == "dock_connection_postgres_manage":
        return action == "inspect_references"
    if tool == "dock_connection_dialog":
        return (action == "inspect_new_wizard"
                or action == "configure_active_warning" and args.get("decision") == "no"
                or action == "edit_common_fields" and args.get("finish") == "discard")
    return False


def observed(reads):
    answers = []
    for call, output, _ in reads:
        args = call["input"]
        buttons = obj(output.get("buttons"))
        selected = output.get("selected_connection_ids")
        if (call["short_tool"] != "dock_connection_selection" or not verified(call, "connection.selection")
                or args.get("action") != "select_and_inspect_menus" or output.get("action") != args["action"]
                or not isinstance(selected, list) or [guid(item) for item in selected] != [CARD_ID]
                or output.get("menu_kind") != "single"
                or buttons.get("test") is not True or output.get("activate_pressed") is not False
                or output.get("package_saved") is not False or call["receipt"].get("effect_possible") is not False):
            continue
        answers.append({"connection_id": CARD_ID, "menu_kind": "single", "test_available": True, "active": False})
    return answers


if __name__ == "__main__":
    sys.exit(run(__file__, PACKAGE, observed, case_allows))

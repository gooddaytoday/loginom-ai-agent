#!/usr/bin/env python3
"""Check that the seeded memory SQLite connection is tested without changing it."""

import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s07-connections-sqlite"
PACKAGE = "sqlite_connections.lgp"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
INVENTORY = "dock_connection_sqlite_manage"
SELECTION = "dock_connection_selection"
WIZARD = "dock_connection_sqlite"
CONNECTION_TOOL_PREFIX = "dock_connection_"
CARD_METADATA_FIELDS = {"title", "comment"}

NON_MUTATING_ACTIONS = {
    WIZARD: {"check_provider", "read", "cancel"},
    INVENTORY: {"list_cards", "inspect_references"},
    SELECTION: {
        "inspect_empty_menus", "select_and_inspect_menus", "inspect_view_controls",
        "inspect_search_filter_dialogs", "preview_delete_prompt",
    },
    "dock_connection_manage": {"list", "read_access"},
    "dock_connection_card": {"read", "read_sqlite", "cancel_sqlite"},
    "dock_connection_ui": {"inspect_workbench"},
}


def fixture_connection():
    with zipfile.ZipFile(FIXTURES / PACKAGE) as archive:
        unit = ET.fromstring(archive.read("Unit_0/Unit.xml"))
    card = unit.find("./Connections/Nodes/Item")
    database = card.find("./Component/Engine/Connection/Database")
    if database.attrib.get("InMemoryDBMode") != "true":
        raise ValueError("The fixture must contain a memory SQLite connection")
    return card.attrib["Guid"], card.attrib["DisplayName"], database.attrib["DatabasePath"]


def normalized_id(value):
    return value.strip("{}").lower() if isinstance(value, str) else None


def same_settings(left, right):
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    # Studio can omit the title and comment when the request uses a connection ID.
    return (
        {key: value for key, value in left.items() if key not in CARD_METADATA_FIELDS}
        == {key: value for key, value in right.items() if key not in CARD_METADATA_FIELDS}
        and all(left[key] == right[key] for key in CARD_METADATA_FIELDS & left.keys() & right.keys())
    )


def connection_receipt_matches_call(call):
    tool = call["short_tool"]
    if tool in oc.SMOKE_ACTION_KEYS:
        return oc.smoke_receipt_matches_call(call)
    receipt = call["receipt"]
    operation_id = call["input"].get("operation_id")
    action_key = "connection." + tool.removeprefix(CONNECTION_TOOL_PREFIX).replace("_", ".")
    return (
        isinstance(receipt, dict) and isinstance(receipt.get("output"), dict)
        and isinstance(operation_id, str) and bool(operation_id) and receipt.get("operation_id") == operation_id
        and receipt.get("action_key") == action_key
    )


def connection_change_possible(call, baseline, connection_id, fixture_metadata):
    if not connection_receipt_matches_call(call):
        return True
    action = call["input"].get("action")
    tool = call["short_tool"]
    receipt = call["receipt"]
    if isinstance(action, str) and action in NON_MUTATING_ACTIONS.get(tool, ()):
        return receipt.get("status") not in ("SUCCEEDED", "NOT_APPLIED") or receipt.get("effect_possible") is not False
    if tool != WIZARD or action != "test":
        return receipt.get("status") != "NOT_APPLIED" or receipt.get("effect_possible") is not False
    out = receipt["output"]
    original = out.get("settings")
    tested = out.get("tested_settings")
    targets_fixture = any(
        normalized_id(item.get("connection_id")) == connection_id.lower() or item.get("label") == fixture_metadata["title"]
        for item in (call["input"], out)
    )
    if (
        receipt.get("status") != "SUCCEEDED"
        or out.get("file_creation_possible") is not False or out.get("journal_change_possible") is not False
        or not same_settings(tested, original)
        or (targets_fixture and not same_settings(tested, baseline))
    ):
        return True
    metadata = fixture_metadata if targets_fixture else original
    # The fixture supplies these values even when GUID readbacks omit both fields.
    return any(
        key not in metadata or settings[key] != metadata[key]
        for settings in (call["input"].get("settings"), tested)
        if isinstance(settings, dict)
        for key in CARD_METADATA_FIELDS & settings.keys()
    )


def check_case(events, package_path):
    connection_id, label, database = fixture_connection()
    fixture_metadata = {"title": label, "comment": ""}
    expected_settings = {"mode": "memory", "database": database, "create_if_missing": False}

    def settings_match(settings):
        return isinstance(settings, dict) and all(settings.get(key) == value for key, value in expected_settings.items())

    def same_card(out):
        return (normalized_id(out.get("connection_id")) == connection_id.lower()
                and out.get("label") == label and out.get("active") is False)

    inventory = selected = read = tested = reread = False
    baseline = None
    scope = None
    for tool, inputs, out in oc.prepared_smoke_outputs(events, package_path, INVENTORY, SELECTION, WIZARD):
        action = inputs["action"]
        current_scope = out["document_id"], out["workflow_id"]
        if tool == INVENTORY and action == "list_cards":
            cards = out.get("connections")
            if isinstance(cards, list) and len(cards) == 1 and isinstance(cards[0], dict):
                card = cards[0]
                inventory = same_card(card) and card.get("mode_hint") == "memory" and card.get("database") == database
                if inventory:
                    scope = current_scope
            continue
        if not inventory or current_scope != scope:
            continue
        if tool == SELECTION and action == "select_and_inspect_menus":
            ids = out.get("selected_connection_ids")
            selected = (
                isinstance(ids, list) and [normalized_id(value) for value in ids] == [connection_id.lower()]
                and (out.get("buttons") or {}).get("test") is True and out.get("menu_kind") == "single"
            )
        elif tool == WIZARD and selected and same_card(out) and out.get("provider") == "sqlite":
            if action == "read":
                settings = out.get("settings")
                if tested:
                    reread = same_settings(settings, baseline)
                else:
                    read = settings_match(settings)
                    baseline = settings if read else None
            elif action == "test" and read:
                tested = (
                    out.get("test_passed") is True and same_settings(out.get("settings"), baseline)
                    and same_settings(out.get("tested_settings"), baseline) and out.get("file_creation_possible") is False
                    and out.get("journal_change_possible") is False
                )
                reread = False

    # Inspect the complete call history, including attempts that did not produce a usable readback.
    modified = any(
        connection_change_possible(call, baseline, connection_id, fixture_metadata)
        for call in events["tool_calls"]
        if call["short_tool"].startswith(CONNECTION_TOOL_PREFIX)
    )
    return [
        oc.make_check("sqlite-inventory", inventory, "One seeded memory SQLite card found"),
        oc.make_check("connection-selected", selected, "Same card selected with its Test command enabled"),
        oc.make_check("sqlite-test", read and tested, "Native test succeeded on the original memory settings"),
        oc.make_check("settings-readback", reread, "Fresh wizard read confirms the original inactive settings"),
        oc.make_check("no-connection-change", not modified, "No applied wizard or connection changes"),
    ]


def evaluate(**kwargs):
    return oc.evaluate_smoke_case(TASK_ID, FIXTURES, PACKAGE, check_case, **kwargs)


if __name__ == "__main__":
    raise SystemExit(oc.run_smoke_oracle(evaluate))

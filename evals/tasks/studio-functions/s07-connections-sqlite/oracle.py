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


def check_case(events, package_path):
    connection_id, label, database = fixture_connection()
    expected_settings = {"mode": "memory", "database": database, "create_if_missing": False}

    def settings_match(settings):
        return isinstance(settings, dict) and all(settings.get(key) == value for key, value in expected_settings.items())

    def same_card(out):
        return (normalized_id(out.get("connection_id")) == connection_id.lower()
                and out.get("label") == label and out.get("active") is False)

    inventory = selected = read = tested = reread = False
    modified = False
    baseline = None
    scope = None
    for tool, inputs, out in oc.prepared_smoke_outputs(events, package_path, INVENTORY, SELECTION, WIZARD):
        action = inputs["action"]
        if (tool == WIZARD and action not in {"check_provider", "read", "test", "cancel"}
                or tool == INVENTORY and action not in {"list_cards", "inspect_references"}
                and out.get("cancelled") is not True):
            modified = True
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
                    reread = settings == baseline
                else:
                    read = settings_match(settings)
                    baseline = settings if read else None
            elif action == "test" and read:
                tested = (
                    out.get("test_passed") is True and out.get("settings") == baseline
                    and out.get("tested_settings") == baseline and out.get("file_creation_possible") is False
                    and out.get("journal_change_possible") is False
                )
                reread = False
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

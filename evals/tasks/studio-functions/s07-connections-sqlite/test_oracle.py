"""Offline checks for SQLite inventory, selection, testing and readback."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_oracle_common import evaluate_smoke, smoke_event

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def sqlite_events(*, test_passed=True, selected_id=None, after_settings=None, test_settings=None):
    connection_id = "631ecdfb-579f-4ae9-95b9-a0d72512af3c"
    label = "Контрольная SQLite"
    settings = {"mode": "memory", "database": "Smoke In Memory", "title": label, "create_if_missing": False}

    def event(tool, action, **output):
        scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
        return smoke_event(tool, scope, {**scope, "package_saved": False, **output})

    card = {"connection_id": connection_id, "label": label, "active": False}
    sqlite = {**card, "provider": "sqlite"}
    return [
        event("dock_connection_sqlite_manage", "list_cards", connections=[
            {**card, "database": "Smoke In Memory", "mode_hint": "memory"},
        ]),
        event("dock_connection_selection", "select_and_inspect_menus",
              selected_connection_ids=[selected_id or connection_id], buttons={"test": True}, menu_kind="single"),
        event("dock_connection_sqlite", "read", **sqlite, settings=settings),
        event("dock_connection_sqlite", "test", **sqlite, settings=settings,
              tested_settings=settings if test_settings is None else test_settings,
              test_passed=test_passed, file_creation_possible=False, journal_change_possible=False),
        event("dock_connection_sqlite", "read", **sqlite, settings=settings if after_settings is None else after_settings),
    ]


class SqliteOracleTest(unittest.TestCase):
    def test_requires_a_successful_test_of_the_seeded_memory_connection(self):
        for events, expected in ((sqlite_events(), "PASS"), (sqlite_events(test_passed=False), "FAIL")):
            with self.subTest(expected=expected):
                result = evaluate_smoke(oracle, events)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_rejects_selected_different_card(self):
        events = sqlite_events(selected_id="f1048e4c-c86d-4194-a563-e8444ed23375")
        self.assertEqual(evaluate_smoke(oracle, events)["verdict"], "FAIL")

    def test_rejects_test_of_changed_settings_or_missing_readback(self):
        for events in (
            sqlite_events(test_settings={"mode": "memory", "database": "Other database"}),
            sqlite_events(after_settings={"mode": "file"}),
            sqlite_events()[:-1],
        ):
            with self.subTest(events=events):
                self.assertEqual(evaluate_smoke(oracle, events)["verdict"], "FAIL")

    def test_rejects_applying_wizard_changes_even_when_settings_are_restored(self):
        events = sqlite_events()
        scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": "update"}
        events.insert(3, smoke_event("dock_connection_sqlite", scope, {**scope, "package_saved": False}))
        self.assertEqual(evaluate_smoke(oracle, events)["verdict"], "FAIL")

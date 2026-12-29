"""Offline checks for SQLite inventory, selection, testing and readback."""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_oracle_common import evaluate_smoke, smoke_event

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def sqlite_events(*, test_passed=True, selected_id=None, after_settings=None, test_settings=None,
                  wizard_selectors=("label", "label", "label")):
    connection_id = "631ecdfb-579f-4ae9-95b9-a0d72512af3c"
    label = "Контрольная SQLite"
    settings = {"mode": "memory", "database": "Smoke In Memory", "create_if_missing": False}
    card_metadata = {"title": label, "comment": ""}
    wizard_calls = iter(wizard_selectors)

    def event(tool, action, **output):
        scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
        selector = {}
        if tool == "dock_connection_sqlite":
            by_label = next(wizard_calls) == "label"
            selector = {"label": label} if by_label else {"connection_id": connection_id}
            if by_label:
                for key in ("settings", "tested_settings"):
                    if key in output:
                        output[key] = {**card_metadata, **output[key]}
        event = smoke_event(tool, {**scope, **selector}, {**scope, "package_saved": False, **output})
        state = event["part"]["state"]
        receipt = json.loads(state["output"])
        receipt["effect_possible"] = action == "test"
        state["output"] = json.dumps(receipt)
        return event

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

    def test_allows_mixing_labels_and_connection_ids(self):
        for selectors in (("label", "connection_id", "connection_id"), ("connection_id", "label", "label")):
            with self.subTest(selectors=selectors):
                result = evaluate_smoke(oracle, sqlite_events(wizard_selectors=selectors))
                self.assertEqual(result["verdict"], "PASS", result["failures"])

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

    def test_audits_mutations_even_without_a_successful_unsaved_receipt(self):
        for tool, action, status, effect, expected in (
            ("dock_connection_manage", "set_active", "SUCCEEDED", True, "FAIL"),
            ("dock_connection_sqlite", "update", "AMBIGUOUS", True, "FAIL"),
            ("dock_connection_sqlite", "connect", "FAILED", True, "FAIL"),
            ("dock_connection_sqlite", "create", "FAILED", False, "FAIL"),
            ("dock_connection_sqlite_manage", "force_delete", "NOT_APPLIED", True, "FAIL"),
            ("dock_connection_sqlite_manage", "force_delete", "NOT_APPLIED", False, "PASS"),
            ("dock_connection_selection", "delete", "NOT_APPLIED", None, "FAIL"),
            ("dock_connection_manage", "rename", None, None, "FAIL"),
        ):
            with self.subTest(tool=tool, action=action, status=status, effect=effect):
                scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
                event = smoke_event(tool, scope, scope, status=status)
                state = event["part"]["state"]
                receipt = json.loads(state["output"])
                if effect is not None:
                    receipt["effect_possible"] = effect
                state["output"] = json.dumps(receipt) if status is not None else ""
                events = [*sqlite_events(), event]
                result = evaluate_smoke(oracle, events)
                self.assertEqual(result["verdict"], expected, result["failures"])
                check = next(check for check in result["checks"] if check["id"] == "no-connection-change")
                self.assertEqual(check["passed"], expected == "PASS")

    def test_audits_legacy_and_other_connection_tools(self):
        for suffix, action, status, effect, expected in (
            ("card", "set_active", "SUCCEEDED", True, "FAIL"),
            ("card", "update_sqlite", "SUCCEEDED", False, "FAIL"),
            ("card", "connect_sqlite", "AMBIGUOUS", True, "FAIL"),
            ("card", "update_sqlite", "NOT_APPLIED", True, "FAIL"),
            ("card", "update_sqlite", "NOT_APPLIED", False, "PASS"),
            ("card", "read", "SUCCEEDED", False, "PASS"),
            ("postgres_manage", "delete", "AMBIGUOUS", True, "FAIL"),
            ("postgres_manage", "delete", "NOT_APPLIED", False, "PASS"),
        ):
            with self.subTest(tool=suffix, action=action, status=status, effect=effect):
                scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
                event = smoke_event("dock_connection_manage", scope, scope, status=status)
                event["part"]["tool"] = "loginom_dock_connection_" + suffix
                state = event["part"]["state"]
                receipt = json.loads(state["output"])
                receipt.update(action_key="connection." + suffix.replace("_", "."), effect_possible=effect)
                state["output"] = json.dumps(receipt)
                result = evaluate_smoke(oracle, [*sqlite_events(), event])
                self.assertEqual(result["verdict"], expected, result["failures"])
                check = next(check for check in result["checks"] if check["id"] == "no-connection-change")
                self.assertEqual(check["passed"], expected == "PASS")

    def test_audits_connection_ui_workbench_reads(self):
        for action, status, receipt_fields, expected in (
            ("inspect_workbench", "SUCCEEDED", {"effect_possible": False}, "PASS"),
            ("inspect_workbench", "NOT_APPLIED", {"effect_possible": False}, "PASS"),
            ("inspect_workbench", "SUCCEEDED", {"effect_possible": True}, "FAIL"),
            ("inspect_workbench", "SUCCEEDED", {}, "FAIL"),
            ("inspect_workbench", "AMBIGUOUS", {"effect_possible": False}, "FAIL"),
            ("inspect_workbench", "SUCCEEDED", {"effect_possible": False, "operation_id": "unmatched"}, "FAIL"),
            ("create_blank", "SUCCEEDED", {"effect_possible": False}, "FAIL"),
        ):
            with self.subTest(action=action, status=status, receipt_fields=receipt_fields):
                scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
                event = smoke_event("dock_connection_manage", scope, {**scope, "package_saved": False}, status=status)
                event["part"]["tool"] = "loginom_dock_connection_ui"
                state = event["part"]["state"]
                receipt = json.loads(state["output"])
                receipt.update(action_key="connection.ui", **receipt_fields)
                state["output"] = json.dumps(receipt)
                result = evaluate_smoke(oracle, [event, *sqlite_events()])
                self.assertEqual(result["verdict"], expected, result["failures"])
                check = next(check for check in result["checks"] if check["id"] == "no-connection-change")
                self.assertEqual(check["passed"], expected == "PASS")

    def test_audits_every_test_for_side_effects_and_changed_settings(self):
        for index in (0, 5):
            for patch, expected in (
                ({}, "PASS"),
                ({"file_creation_possible": True}, "FAIL"),
                ({"journal_change_possible": True}, "FAIL"),
                ({"journal_change_possible": None}, "FAIL"),
                ({"tested_settings": {"mode": "memory", "database": "Other", "create_if_missing": False}}, "FAIL"),
                ({"tested_settings": {"mode": "memory", "database": "Smoke In Memory",
                                      "create_if_missing": False, "title": "Changed", "comment": ""}}, "FAIL"),
            ):
                with self.subTest(index=index, patch=patch):
                    events = sqlite_events()
                    test_call = sqlite_events()[3]["part"]["state"]
                    receipt = json.loads(test_call["output"])
                    event = smoke_event("dock_connection_sqlite", {
                        key: value for key, value in test_call["input"].items() if key != "operation_id"
                    }, {**receipt["output"], **patch})
                    events.insert(index, event)
                    if index == 5:
                        events.extend(sqlite_events()[3:])
                    result = evaluate_smoke(oracle, events)
                    self.assertEqual(result["verdict"], expected, result["failures"])
                    check = next(check for check in result["checks"] if check["id"] == "no-connection-change")
                    self.assertEqual(check["passed"], expected == "PASS")

    def test_audits_receipts_for_non_mutating_actions(self):
        for tool, action in (
            ("dock_connection_sqlite", "cancel"),
            ("dock_connection_selection", "preview_delete_prompt"),
            ("dock_connection_sqlite", "read"),
            ("dock_connection_manage", "list"),
        ):
            for status, effect, matches, expected in (
                ("AMBIGUOUS", True, True, "FAIL"),
                ("AMBIGUOUS", False, True, "FAIL"),
                ("SUCCEEDED", True, True, "FAIL"),
                ("SUCCEEDED", None, True, "FAIL"),
                ("SUCCEEDED", "missing", True, "FAIL"),
                ("SUCCEEDED", False, False, "FAIL"),
                ("SUCCEEDED", False, True, "PASS"),
                ("NOT_APPLIED", False, True, "PASS"),
            ):
                with self.subTest(tool=tool, action=action, status=status, effect=effect, matches=matches):
                    scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
                    event = smoke_event(tool, scope, scope, status=status)
                    state = event["part"]["state"]
                    receipt = json.loads(state["output"])
                    if effect != "missing":
                        receipt["effect_possible"] = effect
                    if not matches:
                        receipt["operation_id"] = "different-operation"
                    state["output"] = json.dumps(receipt)
                    result = evaluate_smoke(oracle, [*sqlite_events(), event])
                    self.assertEqual(result["verdict"], expected, result["failures"])

    def test_audits_test_metadata_with_mixed_selectors_and_before_read(self):
        for index, selector, request_patch, tested_patch, expected in (
            (0, "connection_id", {"title": "Пробное имя"}, {"title": "Пробное имя"}, "FAIL"),
            (0, "connection_id", {"comment": "Probe"}, {}, "FAIL"),
            (0, "connection_id", {}, {"comment": "Probe"}, "FAIL"),
            (0, "connection_id", {"title": "Контрольная SQLite", "comment": ""}, {}, "PASS"),
            (3, "label", {"title": "ChangedTitle"}, {}, "FAIL"),
        ):
            with self.subTest(index=index, selector=selector, requested=request_patch, tested=tested_patch):
                events = sqlite_events(wizard_selectors=("connection_id", selector, "label"))
                event = events[3]
                state = event["part"]["state"]
                state["input"]["settings"] = request_patch
                receipt = json.loads(state["output"])
                receipt["output"]["tested_settings"].update(tested_patch)
                state["output"] = json.dumps(receipt)
                if index == 0:
                    events = [event, *sqlite_events(wizard_selectors=("connection_id",) * 3)]
                result = evaluate_smoke(oracle, events)
                self.assertEqual(result["verdict"], expected, result["failures"])
                check = next(check for check in result["checks"] if check["id"] == "no-connection-change")
                self.assertEqual(check["passed"], expected == "PASS")

    def test_requires_successful_receipt_for_every_sqlite_test(self):
        for status, expected in (("AMBIGUOUS", "FAIL"), ("NOT_APPLIED", "FAIL"), ("SUCCEEDED", "PASS")):
            with self.subTest(status=status):
                event = sqlite_events()[3]
                state = event["part"]["state"]
                receipt = json.loads(state["output"])
                receipt.update(status=status, effect_possible=True)
                state["output"] = json.dumps(receipt)
                result = evaluate_smoke(oracle, [event, *sqlite_events()])
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_rejects_applying_wizard_changes_even_when_settings_are_restored(self):
        events = sqlite_events()
        scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": "update"}
        events.insert(3, smoke_event("dock_connection_sqlite", scope, {**scope, "package_saved": False}))
        self.assertEqual(evaluate_smoke(oracle, events)["verdict"], "FAIL")

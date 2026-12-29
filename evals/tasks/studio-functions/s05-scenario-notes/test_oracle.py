"""Contract tests for the notes lifecycle."""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_oracle_common import evaluate_smoke, smoke_event

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle


def note_event(action, **output):
    scope = {"document_id": "doc-1", "workflow_id": "flow-1", "action": action}
    return smoke_event("dock_scenario_notes", scope, {**scope, "package_saved": False, **output})


def lifecycle(*, final_annotations=None, updated_id="annotation-1"):
    initial = {"annotation_id": "annotation-1", "text": "Черновик поставки", "text_truncated": False}
    updated = {"annotation_id": updated_id, "text": "**Поставка проверена**", "text_truncated": False}
    return [
        note_event("read", annotations=[], comments=[]),
        note_event("annotation_create", annotation=initial),
        note_event("read", annotations=[initial], comments=[]),
        note_event("annotation_update", annotations=[updated]),
        note_event("read", annotations=[updated], comments=[]),
        note_event("annotation_delete", deleted_ids=[updated_id]),
        note_event("read", annotations=[] if final_annotations is None else final_annotations, comments=[]),
    ]


class NotesOracleTest(unittest.TestCase):
    def test_requires_full_lifecycle_and_fresh_reads(self):
        for events, expected in ((lifecycle(), "PASS"), (lifecycle()[:-1], "FAIL")):
            with self.subTest(expected=expected):
                result = evaluate_smoke(oracle, events)
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_allows_enabling_markdown_before_the_initial_read(self):
        for changed in (True, False):
            with self.subTest(changed=changed):
                events = [note_event("set_markdown", markdown_enabled=True, changed=changed), *lifecycle()]
                events[0]["part"]["state"]["input"]["markdown_enabled"] = True
                result = evaluate_smoke(oracle, events)
                self.assertEqual(result["verdict"], "PASS", result["failures"])

    def test_rejects_replaced_note_or_note_still_on_canvas(self):
        for events in (
            lifecycle(updated_id="another-note"),
            lifecycle(final_annotations=[{"annotation_id": "annotation-1"}]),
        ):
            with self.subTest(events=events):
                self.assertEqual(evaluate_smoke(oracle, events)["verdict"], "FAIL")

    def test_audits_mutations_after_the_last_confirmed_read(self):
        for action, status, effect, expected in (
            ("annotation_create", "AMBIGUOUS", True, "FAIL"),
            ("annotation_edit", "FAILED", False, "FAIL"),
            ("annotation_delete", "NOT_APPLIED", True, "FAIL"),
            ("future_action", "NOT_APPLIED", None, "FAIL"),
            ("annotation_create", "NOT_APPLIED", False, "PASS"),
        ):
            with self.subTest(action=action, status=status, effect=effect):
                event = note_event(action)
                state = event["part"]["state"]
                receipt = json.loads(state["output"])
                receipt["status"] = status
                if effect is not None:
                    receipt["effect_possible"] = effect
                state["output"] = json.dumps(receipt)
                unconfirmed_read = note_event("read", annotations=[], comments=[])
                unconfirmed_read["part"]["state"]["output"] = ""
                result = evaluate_smoke(oracle, [*lifecycle(), event, unconfirmed_read])
                self.assertEqual(result["verdict"], expected, result["failures"])

    def test_rejects_saved_oracle_fixture(self):
        self.assertEqual(evaluate_smoke(oracle, lifecycle(), changed_file=oracle.PACKAGE)["verdict"], "FAIL")

    def test_distinguishes_provider_error_from_incorrect_notes(self):
        failure = {"type": "error", "error": {"name": "ProviderAuthError", "data": {"statusCode": 401}}}
        self.assertEqual(evaluate_smoke(oracle, [failure], exit_code=1)["verdict"], "ERROR")

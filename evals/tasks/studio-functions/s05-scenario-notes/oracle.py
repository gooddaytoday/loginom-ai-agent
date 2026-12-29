#!/usr/bin/env python3
"""Check creation, editing and removal through separate Studio canvas readbacks."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import oracle_common as oc

TASK_ID = "s05-scenario-notes"
PACKAGE = "scenario_notes.lgp"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
INITIAL_TEXT = "Черновик поставки"
UPDATED_TEXT = "**Поставка проверена**"


def matching_note(row, note_id, expected):
    return (
        isinstance(row, dict) and isinstance(note_id, str) and bool(note_id)
        and row.get("annotation_id") == note_id and row.get("text") == expected
        and row.get("text_truncated") is False
    )


def snapshot(out, note_id=None, expected=None):
    rows = out.get("annotations")
    if (out.get("annotations_truncated") is True or out.get("comments_truncated") is True
            or out.get("comments") != [] or not isinstance(rows, list)):
        return False
    return rows == [] if expected is None else len(rows) == 1 and matching_note(rows[0], note_id, expected)


def check_case(events, package_path):
    outputs = list(oc.prepared_smoke_outputs(events, package_path, "dock_scenario_notes"))
    # Keep readbacks between the actions that changed the canvas.
    reads = [[]]
    mutations = []
    last_read = None
    for _, inputs, out in outputs:
        action = inputs["action"]
        if action == "read":
            reads[-1].append(out)
            last_read = inputs
        elif action != "set_markdown":
            mutations.append((action, out))
            reads.append([])
    scope = {(out["document_id"], out["workflow_id"]) for _, _, out in outputs}
    sequence_ok = len(scope) == 1 and [action for action, _ in mutations] == [
        "annotation_create", "annotation_update", "annotation_delete",
    ]
    created = updated = deleted = False
    if sequence_ok:
        (_, creation), (_, update), (_, deletion) = mutations
        annotation = creation.get("annotation") or {}
        note_id = annotation.get("annotation_id")
        updated_rows = update.get("annotations")
        created = (bool(reads[0]) and snapshot(reads[0][-1]) and matching_note(annotation, note_id, INITIAL_TEXT)
                   and bool(reads[1]) and snapshot(reads[1][-1], note_id, INITIAL_TEXT))
        updated = (isinstance(updated_rows, list) and len(updated_rows) == 1
                   and matching_note(updated_rows[0], note_id, UPDATED_TEXT)
                   and bool(reads[2]) and snapshot(reads[2][-1], note_id, UPDATED_TEXT))
        deleted = (bool(note_id) and deletion.get("deleted_ids") == [note_id]
                   and bool(reads[3]) and snapshot(reads[3][-1]))
        if deleted:
            # A later attempt can change the canvas even if it yielded no usable output.
            for call in reversed(oc.find_tool_calls(events, "dock_scenario_notes")):
                if call["input"] is last_read:
                    break
                if call["input"].get("action") in ("read", "set_markdown"):
                    continue
                receipt = call["receipt"] or {}
                if (not oc.smoke_receipt_matches_call(call) or receipt.get("status") != "NOT_APPLIED"
                        or receipt.get("effect_possible") is not False):
                    deleted = False
                    break
    return [
        oc.make_check("created-and-read", created, "Initial canvas and one created note read from Studio"),
        oc.make_check("edited-and-read", updated, "Same note ID and exact updated Markdown read from Studio"),
        oc.make_check("deleted-and-read", deleted, "Same note removed, canvas read back empty and no later note changes possible"),
    ]


def evaluate(**kwargs):
    return oc.evaluate_smoke_case(TASK_ID, FIXTURES, PACKAGE, check_case, **kwargs)


if __name__ == "__main__":
    raise SystemExit(oc.run_smoke_oracle(evaluate))

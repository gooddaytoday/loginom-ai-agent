# Check the active collaboration graph

Use `dock_collaboration_graph_check` on a prepared, active scenario canvas in Studio 7.4.2. It works for drafts and for saved packages in writable and read-only mode. Open the intended scenario, then pass the exact `document_id` and `workflow_id` from preparation. Use a fresh `operation_id` for each new observation.

Pass `expected_labels` as an array of the exact displayed captions, including each repeated caption. Comparison ignores order and preserves case, internal whitespace and line breaks. Use a JSON newline escape for a multi-line caption, for example `["A\nB"]`. Pass `[]` to expect zero visible labels or omit the field to skip comparison.

The result includes the active tab and canvas IDs, `package_ref.path` (`null` for a draft), `package_ref.read_only`, `save_enabled`, `save_as_enabled`, `labels` and `label_count`. A read-only package can still have Save As enabled. The check opens and closes its own Packages menu and reports `package_saved: false`.

`comparison` is `null` when omitted. Otherwise it includes `matches`, `missing_labels` and `extra_labels`, with one entry per unmatched occurrence. A mismatch is a successful observation. `read_only_warning` is the warning text when that toast is visible for the exact package path at readback. A `null` value describes that instant only. The warning gives two possible reasons and the graph labels describe the loaded canvas only.

For two-session comparisons, run this check in each prepared scenario and after each requested reopen. Use the returned path, mode, buttons and label counts for the comparison. File equality and notification history require separate evidence.

If the request is rejected, use the IDs from a fresh preparation of the intended scenario and supply string labels. If Studio reports `NOT_APPLIED`, follow the receipt message. Re-select the target if it changed, wait for the canvas to finish loading, and resolve any visible dialog or menu in Studio. Retry with a fresh operation ID once cleanup is confirmed. If Dock retains a pending check with unconfirmed menu cleanup, close the menu manually, inspect the original operation and use a fresh prepared Dock session for a new check if necessary.

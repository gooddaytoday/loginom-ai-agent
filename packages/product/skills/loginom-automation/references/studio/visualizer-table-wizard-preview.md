# Table preview in a node wizard

Use `dock_visualizer_table_wizard_preview` in a writable prepared Loginom Studio 7.4.2 workflow. Supply `operation_id`, `document_id`, `workflow_id` and `action`.

- From the scenario graph, supply `node_id`. An active node requires explicit `allow_deactivate: true` because opening the wizard deactivates it. The default `false` refuses with `WIZARD_DEACTIVATION_REQUIRED` before selecting or configuring an active node.
- In an already open node wizard, omit `node_id` or use the ID of its owner. The tool can advance through wizard pages to the visible Preview button.
- `close_preview` defaults to `true`. `return_to_scenario` defaults to `true` when the tool opens the wizard and to `false` when the wizard was already open. Explicit `return_to_scenario: true` closes the preview and discards the wizard draft before returning to the graph, including when `close_preview: false`.
- Use `return_to_scenario: false, close_preview: false` to keep the preview open for a follow-up call. Check `wizard_opened_by_tool`, `wizard_open`, `preview_open` and `returned_to_scenario` in the receipt. The package is never saved.

## Read the preview

Use `action: "read"`. `max_rows` is 0–100 (default 20). `max_columns` is 1–20 (default 10). Set `max_rows: 0` for column metadata only.

`row_count` is the number of records in the preview store, whose cap is 100. `rows` contains rendered cell strings in visible column order, with `null` for a stored null and `""` for a blank non-null cell. Studio may display rounded numbers and omit seconds in timestamps. The metadata includes the index, label, visibility and pinning of each returned column. Visible columns precede any returned hidden columns. Check `rows_truncated` and `columns_truncated` for omissions due to the requested limits or receipt size.

The preview supports visibility and pinning. Sorting, filtering, search and format controls are unavailable.

## Adjust temporary columns

Use `action: "columns"` with `columns: {hide, show, pin, unpin}`. Each command is an optional array of exact displayed labels or zero-based string indices. Use an unambiguous index when a label is repeated. Keep at least one data column visible. Show a hidden column before pinning it, either in the same request or in a preceding call. Use unique targets within each list. Hiding and showing, hiding and pinning, and pinning and unpinning the same target are conflicts.

Set `reopen_preview: true` with either action to close and reopen the same preview and read the reset layout. Visibility and pinning changes are temporary and reset on reopening.

## Refusals

`WIZARD_PREVIEW_SCENARIO_REQUIRED` means the prepared workflow, graph node or open wizard owner did not match. `WIZARD_PREVIEW_UNAVAILABLE` means Preview is missing or disabled. `WIZARD_PREVIEW_COLUMN_UNAVAILABLE`, `WIZARD_PREVIEW_COLUMN_AMBIGUOUS` and `WIZARD_PREVIEW_INVALID` identify column request errors. `WIZARD_PREVIEW_ERROR` reports a Studio execution error. When the result is `WIZARD_PREVIEW_UNCONFIRMED`, inspect the original operation before retrying.

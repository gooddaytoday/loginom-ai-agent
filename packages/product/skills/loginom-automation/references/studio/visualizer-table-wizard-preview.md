# Table preview in a node wizard

Use `dock_visualizer_table_wizard_preview` in a writable prepared Loginom Studio 7.4.2 workflow. Supply `operation_id`, `document_id`, `workflow_id` and `action`.

- From the scenario graph, supply `node_id`. An active node requires explicit `allow_deactivate: true` because opening the wizard deactivates it. The default `false` refuses with `WIZARD_DEACTIVATION_REQUIRED` before selecting or configuring an active node.
- In an already open node wizard, omit `node_id` or use the ID of its owner. The tool can advance through wizard pages to the visible Preview button.
- `close_preview` defaults to `true`. `return_to_scenario` defaults to `true` when the tool opens the wizard and to `false` when the wizard was already open. A requested return closes the preview even with `close_preview: false` and applies on preview failure too. The tool can discard its own wizard draft. If closing a previously open wizard prompts for confirmation, the tool chooses «Нет», keeps the draft open, and confirms that the preview and confirmation have closed. After a successful preview read, this returns `WIZARD_PREVIEW_UNSAVED_CHANGES` with `cleanup_complete: true`. The same Dock session can accept another call.
- Use `return_to_scenario: false, close_preview: false` to keep the preview open for a follow-up call. Check `wizard_opened_by_tool`, `wizard_open`, `preview_open` and `returned_to_scenario` in the receipt. The package is never saved.

## Read the preview

Use `action: "read"`. `max_rows` is 0–100 (default 20). `max_columns` is 1–20 (default 10). Set `max_rows: 0` for column metadata only.

`row_count` is the number of records in the preview store, whose cap is 100. With `row_cap_reached: true`, the full output size is unknown and may be 100 or more rows. `rows_truncated` is true if the cap was reached or the receipt omits preview rows. `rows` contains rendered cell strings in visible column order, with `null` for a stored null and `""` for a blank non-null cell. Studio may display rounded numbers and omit seconds in timestamps. The metadata includes the index, label, visibility and pinning of each returned column. Visible columns precede any returned hidden columns. Check `columns_truncated` for omissions due to the requested limit or receipt size.

The preview supports visibility and pinning. Sorting, filtering, search and format controls are unavailable.

## Adjust temporary columns

Use `action: "columns"` with `columns: {hide, show, pin, unpin}`. Each command is an optional array of strings. A zero-based `index` takes precedence over an exact displayed `label`. The tool matches a label only when no index matches.

For a numeric or repeated label, pass the column's own `index` from the returned `columns` array. The array position can change when columns are hidden or pinned. For example, with headers `["Col0", "0", "1", "2"]`, `hide: ["0"]` hides `Col0`. The column labeled `"0"` has `index: "1"`, so use `hide: ["1"]` to hide it.

Keep at least one visible data column on each side (pinned or unpinned) that contains columns. A plan that would hide the last visible column on either side is refused before any column change. Show a hidden column before pinning or unpinning it, either in the same request or in a preceding call. Use unique targets within each list. Hiding and showing, hiding and pinning, and pinning and unpinning the same target are conflicts.

Set `reopen_preview: true` with either action to close and reopen the same preview and read the reset layout. Visibility and pinning changes are temporary and reset on reopening.

## Refusals

`WIZARD_PREVIEW_SCENARIO_REQUIRED` means the prepared workflow, graph node or open wizard owner did not match. `WIZARD_PREVIEW_UNAVAILABLE` means Preview is missing or disabled. `WIZARD_PREVIEW_COLUMN_UNAVAILABLE`, `WIZARD_PREVIEW_COLUMN_AMBIGUOUS` and `WIZARD_PREVIEW_INVALID` identify column request errors. `WIZARD_PREVIEW_ERROR` reports a Studio execution error. A deactivation or column edit before a failure is reported with `effect_possible: true`. The original preview error code takes priority when the tool keeps a user draft or cannot confirm cleanup. A confirmed error with completed cleanup, including `WIZARD_PREVIEW_UNSAVED_CHANGES`, has status `FAILED` after a column edit or deactivation and `NOT_APPLIED` otherwise. An unconfirmed gesture or incomplete cleanup returns `AMBIGUOUS` with `effect_possible: true`. Inspect the original operation before retrying.

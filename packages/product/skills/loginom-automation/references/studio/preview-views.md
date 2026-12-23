# Quick Preview views

Use these operations in Studio 7.4.2 after preparing the scenario and opening Quick Preview on the intended output. Each call needs a fresh `operation_id` and the prepared `document_id` and `workflow_id`. The current preview can be floating, maximized, or docked and expanded. Read the current view before changing it. The tools work in read-only packages and report `package_saved: false`.

## Table and record form

Use `dock_preview_table` with one action per call.

- `read` returns the active `view_mode`, total rows, rendered row count, selection and view details. In grid mode, `sample_rows` defaults to 10 and accepts 0–50. The sample comes from rendered rows. Fields use technical names, even when labels match. Display text reflects Studio formatting and can contain an ellipsis or replacement character. Use `is_null` to distinguish a missing value from empty text, zero and false.
- `set_mode` takes `view_mode: "grid" | "form"`.
- Grid `configure_columns` takes `show_columns`, `hide_columns`, `lock_columns` or `unlock_columns` as arrays of technical names. To reorder a column, pass `move_column: {column, target, position}` with `position: "before" | "after"`. Keep a data column visible. Studio can disable locking or unlocking at group boundaries.
- Form `form_navigate` takes `step: "first" | "prev" | "next" | "last"`, or `row_input` as a string and `commit: "enter" | "blur" | "keep"` (default `"enter"`). Positions are one-based. Use `row_number`, `row_input_text`, and the first returned field to check Studio's response to invalid or uncommitted input.
- Form `form_search` takes `field: "display_name" | "name"` (default `"display_name"`), `query`, `clear: true`, or `navigate: "next" | "prev"`. Show the Name header before searching by technical name.
  After a new query, `search.current_match_index` is `null`. The first `next` activates match 1, and a second `next` to match 2 lets you use `prev`.
  Studio stops at the search boundaries. A standalone `prev` before or at the first match, or `next` at the last match, returns `NOT_APPLIED` with `PREVIEW_SEARCH_UNAVAILABLE` and `effect_possible: false` before clicking.
- Form `form_configure` takes `show_display_name`, `show_name`, or `move_field: {name, direction, steps}`. Keep at least one of the two headers visible. Direction is `"up" | "down"`, and steps defaults to one. `fields_total` counts all keys in the form store. `fields_truncated` indicates a shortened field list.
- `select_and_copy` takes the active `surface: "grid" | "form"`. Grid accepts one-based `row` or inclusive `rows: [first, last]` and contiguous visible `columns` by technical name. Use `__row_number__` to target the row number. In the form use contiguous technical field names in `columns` for the current record. Pass `copy: true` to copy. `focus_toolbar: true` checks copying when the mode button has focus. For grid read-only checks, use `probe_readonly_edit: "delete" | "paste"`. Delete requires an active, isolated modal `PreviewWindow` with its own visible mask and verified grid focus. In the docked `pnlDown` panel, Delete returns `NOT_APPLIED` with `PREVIEW_DELETE_REQUIRES_MODAL` and `effect_possible: false` before any click or keystroke. The paste probe restores the clipboard.

## Variables and tree

Use `dock_preview_structured`. `read` detects the active `kind: "variables" | "tree"`, or checks the supplied kind. The tree listing follows visible branches. Use `path_id` for repeated labels and after sorting. A nonempty tree whose visible rows cannot be resolved returns `PREVIEW_STRUCTURED_NOT_READY`.
Variables expose `Value` as the canonical column name in responses. `copy_cell`, `sort`, and `configure_columns` also accept `ValueVariant` for this column. The screen supplies `display_value` and the underlying variant distinguishes null from an empty string. Each variable row and visible tree node reports `value_truncated` and `contains_replacement` for its displayed value.

- `sort` takes `kind`, an optional technical `column` (defaults to `Name` for variables, `DisplayName` for tree), and `direction: "asc" | "desc" | "clear"`.
- `configure_columns` takes `show_columns` or `hide_columns` with technical column names such as `Description` or `Value`.
- `toggle_tree_node` takes `path_id` or `index_label` and `expanded: true | false`.
- `copy_cell` takes a one-based `row` for variables or `path_id` or `index_label` for tree. `column` defaults to `Value`. A variable cell click can leave the clipboard unchanged.

## Responses and clipboard

Copy and the paste probe require an isolated headless CLI browser. Read `clipboard_changed` before using `copied_text`. `display_text` describes the selected cells. Studio can refuse clipboard writes with `PREVIEW_CLIPBOARD_DENIED`. If the selection no longer identifies the target or new clipboard text differs from the selected text, the operation returns an error.

`PREVIEW_COLUMN_UNAVAILABLE`, `PREVIEW_NAVIGATION_DISABLED` and `PREVIEW_SEARCH_UNAVAILABLE` describe unavailable controls or targets. Re-read the current view and adjust the requested action. Inspect an ambiguous operation before repeating any gesture. Large responses can shorten samples, fields, variables or tree listings with `response_truncated`, or return `PREVIEW_WIRE_BUDGET` when required output exceeds the budget. When copy text is shortened in the response, `response_truncated` and `value_truncated` are true. The clipboard retains the text copied by Studio.

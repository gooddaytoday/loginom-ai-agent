# Duplicates and Coarse Classes

Use `dock_visualizer_duplicates` for «Дубликаты и противоречия» and `dock_visualizer_coarse_classes` for «Конечные классы». Pass a fresh `operation_id` and the prepared `document_id`, `workflow_id` and exact `node_id`. Choose the Component card by `view_guid` if more than one matches. Set `create_if_missing: true` only when adding a card is intended. An untrained card can return `ready: false` on `read` with `allow_untrained: true`. `return_to_scenario` defaults to true. Use `false` when an interaction needs to preserve focus or a panel for the next call.

Results are in `output.data`. Use `max_rows` up to 20 and an optional zero-based `row_offset` for the available row window. Inspect `row_count` and `rows_truncated`. A virtualized grid may have only part of its data available in the active page.

## Duplicates

- `read` returns field roles, visible columns, duplicate and contradiction flags, row and record indices, current focus, and the visible detail panel. Distinguish the displayed row position from the source record number.
- `layout` takes `show_row_number`, `show_record_number`, `show_type_icons`, `header_word_wrap`, `show_nulls`, `detail`, or `flag: {kind, visible}` for `duplicate` or `contradiction`. Studio can disable some controls.
- `focus` takes `row` (one-based) and/or `column` on the visible grid. `go_to_row` takes one-based `row_number` and verifies focus after Studio closes the dialog.
- `format` takes `format_spec` with `column` and optional `width` (0–1000), `decimals` (0–20), `custom_mask`, `thousands_separator`, `currency` or `scientific`. Pass `cancel: true` to check the draft and preserve the applied format.
- `sort` takes `sort.keys` in order, each with `column`, `direction: "asc" | "desc"` and optional `case_sensitive`. The sort object accepts `locale_aware` and `buffer_whole`. An empty key list clears sorting.
- `filter` takes `filter: {enabled, groups}`. Inner arrays are AND conditions and outer arrays are OR groups. Each condition takes `field`, `operator` and the corresponding operand (`value`, `lower` and `upper`, or `values`). Null checks have no operand. Sort and filter support `cancel: true`.
- `search` takes `search: {query, scope, match, case_sensitive, step}`. Use `in_column` with a visible `column`, or use `by_rows` or `by_columns`. Match modes are `substring`, `starts_with` and `whole`. `step` is `first` or `next`.
- `export` takes `format: "xlsx" | "html"`, optional `file_name`, and `overwrite: true` only if replacement was requested. Report the verified `export.relative_path` under `ml-visualizer-exports`, together with the digest when needed.

## Coarse Classes

- `read` returns the selected field, fields with IV and lock state, bin boundaries and statistics, summary bar, and visible chart labels. `Index: -1` identifies the missing-value class. A lock is read-only in this view.
- `field` takes the exact `field` name or label. Use `field_source: "fine_chart"` for the picker in the expanded fine classes chart. First expand the `fine` chart with `return_to_scenario: false`. The default `sidebar` uses the visible field list.
- `layout` accepts `sidebar`, `counts`, `presentation: "grid" | "charts"`, and `chart: {kind, expanded}` for `fine`, `woe` or `iv`. `counts: false` shows shares.
- `statistics` takes `sample: "trained" | "actual" | "trained_actual"`. Actual statistics require a ready actual dataset. Check `actual_stat_loaded: true` before using its values.

These operations use prepared data and keep changes in the open Studio package. Inspect the original operation before repeating any unconfirmed change.

# Table data in Studio

Use `dock_visualizer_table` on an active tabular output in the prepared writable Studio 7.4.2 scenario. Supply a new `operation_id`, the prepared `document_id` and `workflow_id`, the exact `node_id` and the graph port suffix such as `Output_Data-0`.

- `view_guid` selects an existing Table on that port. With no ID, a single Table is selected. If several exist, pass the desired ID.
- `create_if_missing` defaults to false for `read` and true for `sort`, `filter` and `search`. An explicit unknown ID never creates a card.
- `return_to_scenario` defaults to true. Use false to keep the current page and search cursor in Studio between calls. Every successful receipt includes `package_saved: false`.

## Read and pages

Use `action: "read"` to read field names, current sort and filter, paging, selected cell and sample rows. `page` is 1-based and defaults to the current page. `max_rows` defaults to 20 (0–50) and `max_columns` to 10 (1–20). Empty results have page 1 and no rows. `paging.row_count` and `table.row_count` count the filtered table. The cells contain display text or JSON null. Sample rows are page-relative. Check `fields_truncated`, `rows_truncated` and `columns_truncated`. If `filter.condition_count` exceeds the returned number of conditions, the receipt omitted complete groups to fit its byte budget.

When the byte budget shortens a selected cell value to its first 512 characters, `selected_cell.value_truncated` is true. It is false for a full value. Search returns the same selected cell in `search.selected_cell`.

## Sort

With `action: "sort"` supply `sort.keys` in priority order, up to 9 distinct technical columns. Each key supplies `column`, `direction: "asc" | "desc"` and optional `case_sensitive` (false by default, true for string and variant columns). `keys: []` or `clear: true` clears the keys. `locale_aware` and `buffer_whole` are optional booleans. Omitted settings keep their current values.

## Filter

With `action: "filter"`, `filter.groups` replaces the conditions and enables them by default. Groups are joined by OR. Each nonempty group contains conditions joined by AND. Use the technical `field` or `field: ""` for row number. `enabled` by itself toggles the filter and keeps the condition groups. `clear: true` clears the groups and disables the filter by default.

- Use `value` with `<`, `<=`, `>`, `>=`, `=`, `<>`, `contains`, `not_contains`, `starts_with`, `not_starts_with`, `ends_with`, `not_ends_with`. Text operators require text-capable fields.
- Use `lower` and `upper` for `between` and `not_between`.
- Use a nonempty `values` array for `in` and `not_in`. Use `load_unique_values: true` to ask Studio for its list when available. Values outside that list are entered in the editor. JSON null and an empty string are distinct. Use local ISO date-times with seconds and optional milliseconds.
- `is_null`, `not_null`, `is_true` and `is_false` take no operand. The last two require boolean fields. Set `case_sensitive: true` for applicable string or variant operands.

## Search

With `action: "search"`, supply `search.query` (1–256 characters). Set `match` to `substring` (default), `starts_with` or `whole`. `scope` is `by_rows` (default), `by_columns` or `in_column`. For `in_column`, supply a visible technical `column`. `case_sensitive` defaults to false. `step` is `first` (default) or `next` from the current cursor. To chain first and next, keep the same card open with `return_to_scenario: false`. Read `matched`, `visible_match_count` and the 0-based `selected_cell.row_index`.

Inspect the original operation after `TABLE_RESULT_UNCONFIRMED` or another ambiguous receipt. Use the verified graph, output, card and field names when correcting a refusal.

# Read and export Cube detail records

Use `dock_visualizer_cube_detail_records` on an existing Cube in a writable prepared Studio 7.4.2 workflow. Supply `operation_id`, `document_id`, `workflow_id`, `node_id` and `output_port`. The output must be an active table. Supply `view_guid` when the output has multiple Cubes. Changes affect the current visualization. The tool never calls Save or Save As. `return_to_scenario` defaults to true, and the receipt includes `returned_to_scenario` and `package_saved: false`.

Use `enabled: false` on its own with `configure` or `read` to close the panel. Other calls enable it. `mode` selects `table` or `form`. When omitted, sort and search use Table, navigate uses Form, and other actions keep the current record mode or select Table if needed.

Use one of these addresses, or keep the current selection.

- `cell: {row_index, col_index}` uses zero-based coordinates from a Cube matrix read.
- `cell_path: {row_path, col_path, fact?, agg?, display?}` uses exact sequences of header captions or normalized `DW0:DW1:DW2:DW3` header IDs. Use the complete sequence shown for the subtotal or total. The optional selectors disambiguate the fact name, aggregation ID and display ID.

Absolute coordinates can scroll the pivot grid. A cell still missing after scrolling returns `CUBE_CELL_NOT_FOUND`. A `cell_path` must resolve to one currently rendered cell. Use `aggregation` from the matrix header as `agg` and `type` as `display`. With the panel off and no cell address, sort, format (including column changes), search, navigate and export return `CUBE_DETAIL_DISABLED` unless `enabled: true` explicitly opens the panel. An empty intersection returns zero records. A NULL aggregate can still have source records, and NULL source values remain JSON null.

## Actions

- `read` reads Table rows or the current Form record. In Table use `page` (1-based native page of up to 50,000 rows) and `row_offset` (0-based within that page, default 0). `max_rows` defaults to 20 and allows 1–200. Continue with the next offset or native page. `rows_total` counts all records in the intersection. `rows_truncated` indicates an incomplete preview of the requested page.
- `configure` accepts `show_row_number` (#), `show_record_number` (№), `show_type_icons`, `show_nulls`, `wrap_headers` (Table) and `display_mode: label | name | both` (Form). The Form reports which name columns are visible: label, technical name, or both. At least one numbering flag must remain enabled.
- `sort` uses Table. Supply `keys: [{column, direction: asc | desc, case_sensitive?}]` in priority order (up to nine), `locale_aware`, or `clear: true`. Use technical column names. Case sensitivity applies to supported text/variant types.
- `search` uses Table. Supply `query` (1–500 chars), `match: substring | starts_with | whole` (default substring), `scope: by_rows | by_columns | in_column` (default by_rows), `column` for in_column and `case_sensitive` (default false). `step: first` starts the search from the beginning and `step: next` continues it. `from_start: true` selects `first` and `false` selects `next`. Supply either option or both with equivalent values. A conflict returns `CUBE_DETAIL_INVALID`. The default is `first`. A match reports the selected column and zero-based row index within the current page.
- `navigate` uses Form. Supply `step: first | prev | next | last | goto`. Use a 1-based `record_index` for goto. The receipt always reads the actual `record_index` and `record_count`, including after switching measure or cell. Boundary prev/next keeps the current record. An empty intersection has a null record index.
- `format` accepts `columns: [{column, visible?, width?, reset_width?, custom_mask?, reset_format?}]` (up to 100), a full technical-name `order` or `restore_order: true`, `reset_all_widths` and `reset_all_formats`. Width 0 restores auto, otherwise use integer pixels up to 1000. Custom masks up to 128 characters apply to supported number/date types. The Studio Format editor must be available.
- `export` uses the active detail panel. Supply `format: xlsx | html` and optionally `file_name` (1–64 ASCII letters, digits, dot, underscore or hyphen, no leading dot or consecutive dots). A verified download up to 25 MiB is published in `artifacts/cube-exports/` with relative path, byte size and SHA-256. Use the returned file name.

`max_cols` defaults to 20 and allows 1–100 Table columns or Form fields. Check `cols_total` and `cols_truncated`. Preview size can reduce the returned rows or fields further. Form fields include technical name, label and current value.

## Refusals

- Check the prepared workflow and active tabular output for `VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_PREFLIGHT`, `VISUALIZER_VARIABLE_PORT`, `VISUALIZER_TREE_PORT`, `VISUALIZER_INACTIVE`, `VISUALIZER_CARD_NOT_FOUND` and `VISUALIZER_CARD_REQUIRED`.
- Check the address for `CUBE_CELL_NOT_FOUND`, `CUBE_CELL_AMBIGUOUS` and `CUBE_DETAIL_CELL_REQUIRED`. Check the panel or action for `CUBE_DETAIL_DISABLED`, `CUBE_DETAIL_MODE_REQUIRED`, `CUBE_DETAIL_CONTROL_UNAVAILABLE`, `CUBE_DETAIL_NUMBERING_REQUIRED`, `CUBE_DETAIL_RANGE`, `CUBE_DETAIL_INVALID`, `CUBE_DETAIL_FORMAT_INVALID`, `CUBE_FIELD_UNAVAILABLE` and `VISUALIZER_FIELD_UNAVAILABLE`.
- Export refusals include `CUBE_EXPORT_UNAVAILABLE`, `CUBE_EXPORT_FAILED`, `CUBE_EXPORT_INTERRUPTED`, `CUBE_EXPORT_INVALID_SIGNATURE`, `CUBE_EXPORT_FILE_NAME_INVALID`, `CUBE_EXPORT_FORMAT_INVALID` and `CUBE_EXPORT_DIRECTORY_INVALID`.
- Inspect the original operation before repeating any action with `CUBE_DETAIL_RECORDS_UNCONFIRMED`, `CUBE_RESULT_UNCONFIRMED` or an ambiguous effect.

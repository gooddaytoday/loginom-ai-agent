# Studio Table layout and local export

Use `dock_visualizer_table_layout` for an existing Table visualizer on an active tabular node output in a writable prepared Loginom Studio 7.4.2 scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id`, `output_port` and `action`. Set `view_guid` when there is more than one Table on the output. `return_to_scenario` defaults to `true`. A successful receipt always gives `package_saved: false`. Layout changes are in the open package session.

## Read and change columns

- `action: "read"` returns `flags` and the columns in layout order. Each column includes technical `name`, display `label`, `data_type`, `visible`, `pinned`, `order_index`, `width`, `auto_width`, `use_custom_format` and `display_format`. Check `columns_total` and `columns_truncated` for wide tables.
- `action: "columns"` takes `columns` with `hide`, `show`, `show_all`, `hide_all`, `order`, `restore_order`, `pin`, `unpin` and `unpin_all`. Lists take exact technical names. Give a complete permutation, including hidden fields, for `order`. `restore_order: true` restores source-field order. `show_all` shows all fields except `hide`; `hide_all` hides all except `show`. To show and pin a hidden field in one call, put it in both `show` and `pin`.
- Set `show_row_number` (#), `show_record_number` (№), `show_type_icons`, `header_word_wrap` and `show_nulls` inside `columns`. Omitted flags retain their settings. Studio requires at least one of # and № on. Hiding all data columns is allowed when none remain pinned (flags and Format stay available); otherwise keep a visible unpinned data column.
- `apply` (default `true`) works on `columns` and `format`. With `apply: false`, `columns` previews Format-dialog changes only (`hide`, `show`, `show_all`, `hide_all`, `order`, `restore_order`) and `format` previews edits and samples; the tool cancels the dialog, verifies live layout is unchanged, and returns `applied: false`.
- Pinned columns always come first. Ordering and restoring the source order preserve the relative order within the pinned and unpinned groups.

## Format

Use `action: "format"` with `format.columns`, an array keyed by `column` (technical name). Specify only the settings to change.

- `width` is 0–1000 pixels. `0`, `null` or `reset_width: true` uses auto width. The receipt reports `width: null` for auto width and `display_format: null` for the default format.
- Integer and Float standard formatting uses `decimals`, `thousands_separator`, `currency` and `scientific`. Studio can retain the previous currency when the editor is cleared. Use `reset_format: true` to restore the default format or an explicit `custom_mask` without the currency symbol.
- DateTime uses `date_preset`, an exact Studio preset such as `DD/MM/YYYY` or `DD/MM/YYYY HH:NN:SS`. Both numbers and DateTime support `custom_mask` instead of the standard options. The editor must validate the mask before the operation applies it. Pass `sample_value` (nonempty string or finite number) for Integer, Float or DateTime to evaluate `edtSampleSource` into `sample_result` while keeping the current mask when no format options are supplied. Check `sample_value` and `sample_result` on the edited column when available. Columns with requested `sample_value` are always retained in `columns` even when `columns_truncated` is `true`.
- `reset_all_formats: true`, `reset_all_widths: true` and `restore_order: true` also work at the `format` level. String and Boolean fields support width changes. Their value formats, alignment and coloring negative values red are unavailable in this Table editor.

## Export the current table

Use `action: "export"` and `export: {format, file_name?, overwrite?, confirm_large_export?}` to write the current table into `artifacts/table-exports/`. The default `file_name` is `table`. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, with no leading dot or consecutive dots. Use `.xlsx` for `xlsx` or `.html` or `.htm` for `html`. An omitted extension is added automatically. Symlinked directories and targets are refused. `overwrite` defaults to `false`. Set it to `true` only to replace an existing regular file.

Studio may warn when the estimate exceeds 100 MB or Excel dimensions are exceeded. With the default `confirm_large_export: false`, the tool declines that warning and publishes zero bytes. Set `confirm_large_export: true` after the user authorizes the warning. The receipt gives `file_name`, `relative_path` from the artifacts directory (for example `table-exports/table.xlsx`), `size_bytes`, `sha256`, `signature_verified: true`, `format_signature` (`zip_ooxml` or `html`) and `temp_cleaned: true`.

## Refusals

- `VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_VARIABLE_PORT`, `VISUALIZER_TREE_PORT`, `VISUALIZER_INACTIVE`, `VISUALIZER_CARD_NOT_FOUND`, `VISUALIZER_CARD_REQUIRED` and `VISUALIZER_FIELD_UNAVAILABLE` indicate target or selection issues.
- `TABLE_LAYOUT_INVALID`, `TABLE_FORMAT_INVALID` and `TABLE_FORMAT_UNSUPPORTED` identify invalid layout or editor settings.
- `TABLE_EXPORT_FILE_NAME_INVALID`, `TABLE_EXPORT_DIRECTORY_INVALID`, `TABLE_EXPORT_EXISTS`, `TABLE_EXPORT_CONFIRMATION_REQUIRED` and `TABLE_EXPORT_INVALID_SIGNATURE` identify export refusals.
- For `TABLE_LAYOUT_UNCONFIRMED`, inspect the original operation before attempting any further change.
- `TABLE_EXPORT_INTERRUPTED` means the staged download is gone and the file was never published. You can start a new export with a new operation ID.

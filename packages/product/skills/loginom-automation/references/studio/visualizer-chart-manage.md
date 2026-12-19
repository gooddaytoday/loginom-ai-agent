# Chart exports, cards and reports

Use `dock_visualizer_chart_manage` in the prepared writable Studio 7.4.2
scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id` and
the graph output suffix, for example `output_port: "Output_Data-0"`.
The operation leaves package changes in memory and reports `package_saved: false`.
`return_to_scenario` defaults to `true`. With `false`, the result stays on the
visualizer or report surface when the action supports it. A refusal returns to
the scenario when Studio confirms the navigation.

## Export

- `action: "export"`, `format: "svg" | "png" | "jpg" | "pdf"`. Select a
  Chart with `view_guid`, or omit it when that port has exactly one Chart.
- Optional `file_name` accepts 1–64 ASCII letters, digits, dots, underscores or
  hyphens. It cannot start with a dot or contain `..`. The format sets the
  extension. Dock adds a numeric suffix if that name already exists.
- Files land under the runtime session's `artifacts/chart-exports` directory.
  The verified receipt returns `relative_path` relative to `artifacts`,
  `file_name`, `format`, `button_format`, `size_bytes`, `sha256`, `signature_verified` and
  `temp_cleaned`. The max size is 25 MiB. No local destination parameter is
  accepted.
- Studio controls export availability. An active Export button can work with
  zero rows or a series without Y (`CHART-281`, `CHART-300`).
  The system save dialog in Embedded (`CHART-164`) is outside the web workflow.
- `CHART_EXPORT_UNAVAILABLE` means Studio disabled Export.
  `CHART_EXPORT_FAILED` means the download failed and Studio returned to the scenario.
  `CHART_EXPORT_INTERRUPTED` means the browser reported a download but its
  temporary file was gone before verification. Both outcomes release Dock.
  `CHART_EXPORT_INVALID_SIGNATURE` means the file was empty, too large
  or had different bytes than the requested format. Input errors include
  `CHART_EXPORT_FILE_NAME_INVALID`, `CHART_EXPORT_FORMAT_INVALID` and
  `CHART_EXPORT_DIRECTORY_INVALID`.

## Visualizer cards

- `cards_list` returns the cards at the specified port with `view_guid`,
  `name`, `kind` and `output_port`. Use `cards_total` and
  `cards_truncated` to detect omitted entries.
- `card_rename` accepts a nonblank `name` (up to 200 characters).
  `card_clone` returns `cloned_view_guid` on the same port.
- `card_copy`, `card_cut` and `card_delete` accept one `view_guid` or
  up to 40 distinct `view_guids` on the requested port. Studio keeps cut
  originals until a successful paste to a different port.
- `card_paste` uses the current Studio visualizer clipboard and returns
  `pasted_view_guids`. `target_node_id` and `target_output_port` default
  to `node_id` and `output_port`. The selected destination determines
  compatibility. The operation reports `CHART_CLIPBOARD_EMPTY` if Studio
  disables paste and `VISUALIZER_INCOMPATIBLE_OUTPUT` if no card can be inserted.
  `incompatible_skipped: true` means Studio inserted the listed cards and
  skipped incompatible ones. A same-port cut can consume the clipboard
  while retaining existing GUIDs.
- `card_delete` and `card_delete_all` confirm Studio's deletion dialog and
  verify which cards disappeared. `card_delete_all` affects the requested
  port and returns `deleted_total`. Both affect cards in the package draft.
- Use `view_guid` when more than one eligible card exists
  (`VISUALIZER_CARD_REQUIRED`). A missing or mismatched card yields
  `VISUALIZER_CARD_NOT_FOUND`. Blank or oversized names yield
  `CHART_CARD_NAME_INVALID`.

## Reports

Use the source Chart's `view_guid`. The report entry must link to that exact
source GUID in the selected group. `group_path: []` selects the report root.
Each segment is a nonblank group name of up to 120 characters, listed from
parent to child, with at most 12 segments. The operation uses Studio's
«Без группы» within the selected menu.

- `report_add` defaults to the root and to `create_groups: true`.
  With one `view_guid`, it returns `in_reports` and `already_in_group`.
  Alternatively give 1–40 distinct Chart `view_guids` on the port. The receipt
  splits them into `added_view_guids` and `already_in_group_view_guids`.
  Creating an intermediate group also adds the selection there.
- `report_move` uses `group_path` and a different `target_group_path`.
  The destination must exist. A name conflict leaves the source in place.
- `report_open` returns the graph title, series names/count, and X/left/right ranges.
  With `return_to_scenario: false`, it leaves the report chart open.
- `report_set_title` takes `title` of up to 200 characters. An empty string
  clears it. Dock checks both the report and the original chart.
- `report_source` returns `source_name`. With `return_to_scenario: false`,
  it leaves the source cards open.
- `report_show` opens the placement and lists that group's report cards.
  With no path it uses the single placement or the first available placement.
  Each row contains `report_id`, `name`, and `kind`. The top-level `view_guid`
  identifies the source Chart.
  See `reports_total` and `reports_truncated` for receipt bounds.
- `report_rename` takes `name` and verifies that the linked source card was
  renamed as well. `report_reload` confirms Studio's data refresh. Set
  `reset_y: true` to reset Y and return `y_reset` and the resulting `viewport`.
- `report_delete` removes the selected report entry and verifies
  `source_card_retained: true` by checking the originating ViewsForm.
- Refusals include `CHART_REPORT_NOT_FOUND`, `CHART_REPORT_GROUP_INVALID`,
  `CHART_REPORT_GROUP_NOT_FOUND` and `CHART_REPORT_GROUP_CONFLICT`.

For `CHART_MANAGE_UNCONFIRMED`, inspect the original `operation_id` before
trying again. A repeated request with the same ID reuses the recorded outcome.
A browser download receipt by itself does not confirm a verified local export.

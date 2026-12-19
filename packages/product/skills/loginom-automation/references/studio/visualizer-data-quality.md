# Data Quality in Studio 7.4.2

In a prepared writable scenario, call `dock_visualizer_data_quality` with
`operation_id`, `document_id`, `workflow_id`, `node_id` and the graph
`output_port` such as `Output_Data-0`. Use a completed node's active tabular
output. If more than one Quality card exists on that output, supply
`view_guid`. An explicit unknown GUID refuses even with creation enabled.

Set `action` to one of the following.

- `read` returns the calculation state, selected tab, units, panel state,
  dataset characteristics and field summary. Use `include_settings: true`
  to read the 22 indicators and all thresholds. Set `tab: "discrete"` or
  `"continuous"` to read that result store when ready without changing the
  active tab. If omitted, the active result tab is read when ready.
- `configure` selects fields by technical name. `selected_fields` replaces
  the selection and accepts `[]`. Use `select_fields` and `deselect_fields`
  for incremental changes or `select_all` / `deselect_all` for bulk selection.
  A boolean field may be selected explicitly. Use `indicators` to change
  individual checkboxes by ID. Set `outlier_method` to `std` or `iqr`.
  Optional thresholds are `std_outlier`, `std_extreme`, `iqr_outlier`,
  `iqr_extreme` (finite and greater than zero), and `max_nulls_percent`
  (0 through 100 inclusive). Calculation defaults on. Use `calculate: false`
  to defer calculation. If you leave the card before calculating, Studio 7.4.2
  restores the last calculated field selection when you reopen it. A changed selection with
  `calculate: false` and `return_to_scenario: true` returns the warning
  `field_selection_requires_calculate_before_leaving`. To retain the new
  selection, use `calculate: true` (the default) or keep the card open with
  `return_to_scenario: false` until a subsequent `calculate`.
  `discard_dialog: true` uses Cancel and verifies the previous dialog values.
- `calculate` waits for results from Studio. Set `recalculate: false` to
  keep an already ready calculation.
- `view` switches `tab` (`summary`, `discrete`, `continuous`), `units`
  (`percent`, `absolute`) or `dataset_panel_collapsed`. Sort the target grid
  with `sort: {column, direction}` (`asc` or `desc`), or
  `sort: {clear: true}` for original field order. Use column IDs or data
  indices in `columns: {show: [...], hide: [...]}`. Some indicator columns
  require recalculation when restored. Check `ready` and `warnings` after
  changing visibility.
- `inspect` selects a technical `field` and a `metric` ID. Omitting
  `metric` for a field selects its histogram. With `histogram_open: true`,
  the field's histogram also opens when its indicator column is hidden.
  Open or close either panel
  with `detail_open` or `histogram_open`. Studio 7.4.2 exposes only
  `detail_mode: "table"` in Data Quality. Requests for `"form"` or
  `"statistics"` return `NOT_APPLIED / DQ_TAB_UNAVAILABLE`.
  Use `show_row_number`, `show_record_number` or `detail_search` in the
  embedded table. Keep at least one numbering column enabled. For a
  discrete histogram, set `histogram_mode` to `all`, `frequent`, `rare`
  or `frequent_and_rare`. An unavailable indicator or empty detail result
  can return zero rows.

Indicator IDs:

```text
qvitQualityIndex qvitNullCount qvitHistogram qvitBoxUnique qvitExtrCount
qvitOutCount qvitEmptyCount qvitSpaceCount qvitSpaceEnding qvitStrLen
qvitValuesRange qvitNegativeCount qvitZeroCount qvitInfinityCount qvitBoxPlot
qvitUniqueCount qvitMin qvitMax qvitMean qvitMedian qvitModa qvitMonotonique
```

`qvitUniqueCount`, `qvitMin`, `qvitMax`, `qvitMean` and `qvitMedian`
are off by default. Check each metric's `calculated` and `not_available`
flags. Dataset characteristics retain Studio's localized display values.
An uncalculated value may be `null` or display «Не вычислено».

Result previews use zero-based `row_offset` and `max_rows` (default 20,
maximum 50). Detail uses `detail_max_rows` (default 10, maximum 50) and
`detail_max_columns` (default 10, maximum 30). Use `detail_page`
(a positive integer) to open the detail panel in table mode on that page.
The default is page 1. If `detail_search` is set and `detail_page` is
omitted, the preview uses the page reached by Studio's search. Requests
beyond the final page return `VISUALIZER_PAGE_OUT_OF_RANGE`.
Table detail includes `page`, `page_count`, `page_size`, zero-based
`row_offset` and the full `row_count`. `rows_truncated` indicates that
the preview omits rows from the full result. Cells contain their display
values or `null` for empty values. Histogram uses
`histogram_offset` and `histogram_max_rows` (default 20, maximum 100).
Check total counts and truncation flags, since the wire budget can shorten
the returned windows further.

Creation defaults on for `configure` and `calculate`, and off for the other
actions. Return to the scenario defaults on. Set `return_to_scenario: false`
to keep the card open for consecutive reads and changes. Changes stay in
package memory and successful receipts have `package_saved: false`. On
`DQ_RESULT_UNCONFIRMED`, inspect the original operation before retrying.

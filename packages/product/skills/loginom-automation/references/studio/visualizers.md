# Visualizers on a node output

Use `dock_visualizer_card` in the prepared writable Studio 7.4.2 scenario. Use the
`document_id` and `workflow_id` from `dock_prepare`, and the `node_id` and output
identifier observed on the scenario canvas. Pass the final segment of the port
TID as `output_port`, such as `Output_Data-0`. Keep that segment unchanged so
Studio can distinguish tabular, variable and tree outputs with the same index.

Choose `kind: "table"`, `"statistics"` or `"quality"`. Dock uses a single
matching card on the requested port, or adds one if the port has none of that
kind. With multiple matching cards, use the exact `view_guid` of the intended
card. The receipt returns the port GUID, card GUID and whether a card was added.
A verified preview leaves the visualizer open by default. Pass
`return_to_scenario: true` to return to the same prepared scenario after reading.
The receipt confirms the return with `output.returned_to_scenario: true`.

- **Table:** Pass `page` as a positive, 1-based integer (default `1`). Dock uses
  the Table's native page size and returns row and column counts, the zero-based
  `row_offset`, up to six columns and up to eight rows. Cell text is limited
  to 96 characters. An empty table has one empty page. An out-of-range page
  returns `VISUALIZER_PAGE_OUT_OF_RANGE`.
  For a newly added card, `status` is `FAILED`, `error.code` and
  `output.table_error.code` carry the code, and `phase` is `card_created`. Use
  `sort: {"column":"Value","direction":"desc"}`
  or `"asc"` to apply a single-column sort in the Table and read the resulting
  row order. Prefer the actual column name. A unique displayed label also
  works. A sort can replace the existing sort in that card.
  If Dock adds the Table and then finds the sort column unavailable, `status` is
  `FAILED`, `phase` is `card_created`, and `error.code`/`output.sort_error.code`
  are `VISUALIZER_COLUMN_UNAVAILABLE`. Retry with a new `operation_id`, the
  returned `view_guid` and a corrected `sort.column`.
- **Statistics:** Returns the row count and up to twelve fields from StatView.
  The native indicators include min, max, mean, null count and unique count.
  A null indicator means the value was unavailable in the visualizer.
- **Data Quality:** Clicks «Рассчитать статистики» in QualityView and waits for
  all six computed metrics to stabilize. The receipt includes column count, row
  count, filled fields, complete records, usable columns and RPV in the format
  shown by Studio.
  If the summary is unavailable and Dock verifies the return to the scenario,
  it reports `VISUALIZER_QUALITY_UNAVAILABLE`. For a newly added card, `status`
  is `FAILED`, `phase` is `card_created`, and `error`/`output.quality_error`
  report the failure. Retry on the same card with a new `operation_id`.

Use an already active node and output. Dock stops if the node is running or
the node or output is inactive. Studio hides variable outputs in visualizers.
For a data-tree output, use «Быстрый просмотр» in the scenario.
`VISUALIZER_PREFLIGHT` reports the failed step, a fixed reason code and the
last observed selection and Visualizers control state. For example,
`reason=hit_test` means Dock could not verify a click point for the control.

Use a new `operation_id` for each distinct request. After `AMBIGUOUS` inspect
the original operation and check the card inventory before attempting further
changes. Sending the same request with the same ID returns the recorded outcome.

Card edits stay in the working package. Source activation, source changes and
package writes are separate operations.

## Chart and Cube

Use `dock_visualizer_chart_cube` from the prepared scenario canvas with the same
document, workflow, node and output identity. Use exact technical field names.
Dock checks the active tabular output schema before opening ViewsForm. Unknown
fields and nonnumeric series or facts return `NOT_APPLIED` with
`effect_possible: false` and `cleanup_complete: true`.

- **Диаграмма** (VIEW-07). Pass `kind: "chart"` and `column: "Value"`. Use the
  default row-index X axis and orientation. Dock opens the native series editor
  from the field's drop handler and verifies that Studio draws the requested SVG
  series. `output.chart` includes the trace length and up to eight numeric points.
- **Куб** (VIEW-08). Pass `kind: "cube"`, `dimension: "RowID"` and `fact: "Value"`.
  Use distinct fields and a flat Cube with zero column dimensions. Dock puts the
  dimension in rows and enables «Сумма» in «Настроить факты». `output.cube`
  includes up to eight rendered group labels and formatted cell values. `total`
  is the displayed grand total, or null when it is outside the rendered frame.

Dock opens the matching card or creates one. Pass `view_guid` to choose among
multiple observed cards. A verified receipt confirms return to the prepared
scenario. Chart and Cube edits stay in the working package without Save or Save As.

If the result is `AMBIGUOUS`, inspect the original `operation_id`. When the
original result was verified before an interrupted return, observe the same
scenario and use `accept_observed_state` with that observation and a new
`recovery_operation_id`. The recovery validates the original proof and scenario
without repeating a gesture.

## Linear Regression Report

Use `dock_visualizer_regression_report` with the prepared document, workflow
and node IDs for a trained, active Linear Regression. Dock binds Component and
opens its linear report, adding a card to the working package if absent. Pass
an observed `view_guid` to resolve multiple matching cards. The receipt gives
the intercept, named coefficients and ordinary R² as displayed, and confirms
return to the scenario. Dock does not train, execute, export or save. After
`AMBIGUOUS`, inspect the original operation before taking another action.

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
  For a newly added card, the code appears in `output.table_error.code` and the
  phase is `card_created`. Use `sort: {"column":"Value","direction":"desc"}`
  or `"asc"` to apply a single-column sort in the Table and read the resulting
  row order. Prefer the actual column name. A unique displayed label also
  works. A sort can replace the existing sort in that card.
  If Dock adds the Table and then finds the sort column unavailable, the
  `card_created` phase confirms creation only. `output.sort_error.code` is
  `VISUALIZER_COLUMN_UNAVAILABLE`. Retry with a new `operation_id`, the
  returned `view_guid` and a corrected `sort.column`.
- **Statistics:** Returns the row count and up to twelve fields from StatView.
  The native indicators include min, max, mean, null count and unique count.
  A null indicator means the value was unavailable in the visualizer.
- **Data Quality:** Clicks «Рассчитать статистики» in QualityView and waits for
  all six computed metrics to stabilize. The receipt includes column count, row
  count, filled fields, complete records, usable columns and RPV in the format
  shown by Studio.
  If the summary is unavailable and Dock verifies the return to the scenario,
  it reports `VISUALIZER_QUALITY_UNAVAILABLE`. For a newly added card, the
  `card_created` phase confirms creation and `output.quality_error` reports
  the calculation failure. Use the same card with a new `operation_id` to
  retry the calculation.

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

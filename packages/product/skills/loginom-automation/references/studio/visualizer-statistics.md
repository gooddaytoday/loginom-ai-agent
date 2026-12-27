# Statistics matrix

Use `dock_visualizer_statistics` after `dock_prepare` in a writable Studio 7.4.2
scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id` and the
exact local tabular `output_port`, such as `Output_Data-0`. The output must
already be active. A variable or data-tree output is refused.

If using `dock_visualizer_card` to open Statistics first, pass
`kind: "statistics"` and `return_to_scenario: true`, then use the actual
`output.view_guid` from its receipt. A GUID targets an existing instance and
is required when several Statistics cards share one output. Set
`create_if_missing: true` only when the user requests adding the first card.
This flag requires omitting `view_guid`.

- `action: "read"` returns the current orientation, source row count, shown
  fields, visible indicator ordinals, selected field and a matrix page.
- Start at `field_offset: 0` and set `max_fields` to 1–25 (default 10).
  Continue with the returned `output.matrix.next_offset` and the same card GUID
  until the cursor is null. The reply budget can shorten a page. An incomplete
  Studio store returns `STATISTICS_DATA_UNAVAILABLE` without a partial page.
- `action: "orient"` with `orientation: "rows"` puts indicators on rows.
  Use `orientation: "columns"` to put them back on columns. The reply confirms
  the new orientation and the same `row_count` on the same card.
- In columns mode, `include_graphs: true` includes the field's frequency and mark
  arrays when available. Rows mode omits the two chart ordinals from the visible
  axis and omits the graph arrays. The ordinal slots below retain their indices.

Use a new operation ID for each new request. By default the operation leaves the
card open for follow-up calls. Set `return_to_scenario: true` to return to the
prepared graph. Changes stay in the open package. The tool does not invoke
Save, Save As or a wizard. A successful receipt includes `package_saved: false`.

## Indicator ordinals

Each field's `indicators` array has 17 ordinal slots. Each slot contains a
`status`, `state`, `value` and the original formatted `text`. Distinguish zero,
null, empty text and a missing status. Studio can return large integers as
strings. For strings, the minimum, maximum and mean describe length.

| Ordinal | Indicator | Ordinal | Indicator |
| --- | --- | --- | --- |
| 0 | Histogram | 9 | Upper quartile |
| 1 | Box plot | 10 | IQR |
| 2 | Minimum | 11 | Median absolute deviation |
| 3 | Maximum | 12 | Sum |
| 4 | Mean | 13 | Range |
| 5 | Std. deviation | 14 | Null count |
| 6 | Unbiased variance | 15 | Non-null count |
| 7 | Lower quartile | 16 | Unique count |
| 8 | Median | | |

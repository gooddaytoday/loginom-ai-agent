# Statistics matrix and histogram

Use `dock_visualizer_statistics` after `dock_prepare` for an editable Studio 7.4.2
scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id` and the exact
`output_port` such as `Output_Data-0`. Use `view_guid` for repeated Statistics cards.
Use [card management](visualizer-statistics-manage.md) for inventories and a new
additional instance. Start at the scenario or continue on the exact card previously
opened by this command. `return_to_scenario: true` returns to the prepared scenario.
The source must already be active. Run it explicitly when the user requests execution.
Changes stay in the open package. These commands do not call Save, Save As or a wizard.

## Matrix

- `action: "read"` reads the current orientation, row-count label, shown fields,
  visible indicator ordinals, selected field and calculation availability.
  `create_if_missing: true` explicitly allows the first card on the requested port.
- Use `field_offset` (zero-based), `max_fields` (1–25, default 10) and the returned
  `matrix.next_offset` to enumerate fields. A null cursor means the end.
  Use `include_graphs: true` for Studio's histogram frequency and mark arrays.
- `matrix.fields[].indicators` uses the 17 ordinal slots below. Each slot contains
  `status`, `state`, `value` and the original `text`. Preserve a zero, null value,
  empty display and missing status as distinct observations. Prefer `value` or the
  original formatted text for precise comparisons. Large native integers may be strings.
  Field flags and conversion messages come from the same Studio record. Where rendered,
  the cell notice can supply a reason for a pending value or a missing miniature.
- `action: "orient"`, `orientation: "rows"` puts indicators on rows, and
  `orientation: "columns"` restores them to columns. Studio omits the two chart
  indicators from the transposed indicator axis.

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

For strings, slots 2–4 describe length. Float, Integer, DateTime, Boolean, String and
Variant computations and their precision follow Studio. Compare outliers and
large values with the source separately. Avoid inferring a formula from the tooltip.

## Selectors and manual calculation

Use `action: "configure"`, `selector: "fields"` or `"indicators"` and
`decision: "inspect"`, `"apply"` or `"cancel"`. Use technical field Name strings
or indicator EnumOrd integers in `select` and `deselect`. `select_all: true` or
`false` changes the search scope. Optional `search` uses the native label filter.
Page selector results with `selector_offset` and `selection.next_offset`.
The command checks the reopened selector and actual matrix after editing or cancellation.
A missing restored minimum after clearing all indicators is a known Studio 7.4.2 issue
(STAT-35). Inspect both orientations on a disposable draft when diagnosing it.

At 1,000,000 input cells Studio can defer order and unique statistics independently.
The visible field count does not determine this threshold. Use `action: "calculate"`
with `group: "order"` or `"unique"` and inspect the resulting flags and cells.
`cancel: true` attempts the card's Cancel button during the same requested calculation.
`cancel_requested` records this dispatch and the settled matrix. Compare readiness
before repeating. `completed_before_cancel` means Studio finished first.
`already_unavailable` reports the disabled control and current state.

## Detailed histogram

Use `action: "histogram"` and exact visible `field`, or omit the field to inspect
the current selection. `show: false` closes the panel. `no_selection` means the
panel's old groups were withheld. For a distribution, follow `histogram.next_offset`
using `histogram_offset` and `max_bins` (1–50, default 25). Preserve `Mark` verbatim
and interpret it with `IsNull`. A zero frequency is a real group. The tail of a
buffered grid is read only after the requested range is cached.

Use `sort: {key, direction}` with Index, Mark, CountOf or Percentage and
asc, desc or clear. `percentage` changes visibility of the percent column.
For a discrete field use `settings: {include_null: true}`. For a continuous field
use `settings` with `lower`, `upper` or `intervals`. A null bound or interval count
restores the corresponding automatic setting. The command accepts whole interval
counts from 1 to 1000. `cancel: true` discards the parameter draft. Apply is followed
by control and distribution readback. Hidden rounding and decimals are inaccessible.

See the [STAT coverage and limits](visualizer-statistics-coverage.md).

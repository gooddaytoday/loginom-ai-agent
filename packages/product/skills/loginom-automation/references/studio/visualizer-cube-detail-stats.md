# Cube detail statistics

Use `dock_visualizer_cube_detail_stats` for the Cube's embedded Statistics panel in Studio 7.4.2. Start with a prepared writable scenario, an executed node, its active tabular output, and an existing Cube. To create or arrange a Cube, use [Cube layout](visualizer-cube-layout.md).

Pass `operation_id`, `document_id`, `workflow_id`, `node_id`, and `output_port` (for example `Output_Data-0`). Supply `view_guid` when more than one Cube is available for that output. The tool enables detailing and selects Statistics. All settings apply in the current Studio session. Each successful receipt has `package_saved: false`. By default `return_to_scenario: true` returns to the prepared scenario. Set it to false to leave the Cube open.

## Addressing

Use one selector or leave both out to use the current Cube selection:

- `cell: {row_index, col_index}` uses zero-based coordinates, including subtotal and total cells. Use the absolute indices from the current Cube matrix.
- `cell_path: {row_path, col_path, fact?, agg?, display?}` uses exact header captions or IDs, ordered from outer to inner, excluding fact headers. Include the displayed subtotal or total caption when present. Use `[]` for an axis without header parts. Header IDs use `DW0:DW1:DW2:DW3`. `fact` uses the technical fact name, `agg` the Studio function ordinal and `display` the display-function ordinal. If the path has multiple matches, use a distinguishing fact/function or select the cell by indices.

Absolute coordinates can scroll the pivot grid. A cell still missing after scrolling returns `CUBE_CELL_NOT_FOUND`. A `cell_path` resolves in the current viewport. Use `aggregation` from the matrix header as `agg` and `type` as `display`. The tool confirms the selection before reading the slice and returns its absolute matrix coordinates in `cell`.

All actions can request a positive integer `splitter_height` in CSS pixels. Studio must accept the requested height. The receipt includes the observed height.

## Actions

- `read` returns the selected slice's exact `row_count`, `statistics_status`, visible `fields` and `statistics`, orientation, computation flags, and per-field values in `field_stats`. An empty slice has `row_count: 0`, `statistics_status: "not_computed"`, and `export_available: false`. Uncalculated numeric metrics are omitted when Studio provides a calculation status. The histogram and box plot availability flags are false when their indicators are uncalculated. Variant and conversion warnings appear in `warnings` and suppress values for the affected field.
- `configure` accepts `stats_in_rows`, an exact set of displayed technical `fields`, an exact set of displayed `statistics` IDs, and booleans `extract_unique` and `order_statistics`. Omit settings to retain them. Studio can disable calculations and may expose a calculation as a one-shot action. An unavailable or irreversible change through the current controls is refused.
- `histogram` requires a visible, supported `field` with a nonempty slice. `min` and `max` specify numeric limits or `null` to clear the respective limit. `bins` is a positive integer for continuous fields. `include_null` is a boolean for discrete fields. With `include_null: true`, Studio returns `index: -1` for the `<Null>` bin. `sort` accepts `value_asc`, `value_desc`, `frequency_asc`, `frequency_desc`. `display` accepts `frequency`, `percentage`, `cumulative`. Cumulative frequency is reported in the receipt in original interval order, independent of display sorting. Frequency is always included in the receipt. The tool reads the actual interval labels and frequencies and closes the side panel. When opened from the transposed view, it restores that orientation.

Field, statistic and display lists must be nonempty and contain unique entries. The statistics IDs are 0 histogram, 1 box plot, 2 minimum, 3 maximum, 4 mean, 5 standard deviation, 6 sample variance, 7 lower quartile, 8 median, 9 upper quartile, 10 interquartile range, 11 median absolute deviation, 12 sum, 13 range, 14 null count, 15 non-null count, 16 unique count. The receipt reports availability for the two graphical indicators. Check `field_stats_truncated` and `histogram.intervals_truncated` for results shortened to fit the receipt budget.

## Refusals

- `VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_VARIABLE_PORT`, `VISUALIZER_TREE_PORT`, `VISUALIZER_INACTIVE`, `VISUALIZER_PREFLIGHT` indicate an unavailable scenario, source, or Studio surface.
- `VISUALIZER_CARD_NOT_FOUND`, `VISUALIZER_CARD_REQUIRED` indicate a missing or ambiguous Cube.
- `CUBE_CELL_NOT_FOUND`, `CUBE_CELL_AMBIGUOUS`, `CUBE_FIELD_UNAVAILABLE` indicate an unavailable or ambiguous address or field.
- `CUBE_DETAIL_CONTROL_UNAVAILABLE`, `CUBE_HISTOGRAM_UNAVAILABLE` indicate an unavailable setting or histogram.
- `CUBE_RESULT_UNCONFIRMED` indicates an uncertain result or cleanup. Inspect the original operation ID before repeating a change.

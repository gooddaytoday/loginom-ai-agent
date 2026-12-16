# Chart cards on tabular outputs

Use `dock_visualizer_chart` on an active node in the prepared writable Studio
7.4.2 scenario. Supply new `operation_id`, prepared `document_id` and
`workflow_id`, observed `node_id` and the graph port suffix, e.g.
`Output_Data-0`. Use the technical names from the returned `fields`.
Variable and tree outputs are refused. Activate the node explicitly if needed.

- `action:"read"` opens the existing chart and reads its settings and points.
  Pass `create_if_missing:true` to create a blank card. For `configure`, card
  creation defaults to true. Use `view_guid` to select an existing card when
  several charts belong to that port.
- `action:"configure"` requires at least one setting. `x` accepts
  `column`, `labels_column` and `scale` (`linear`, `log`, `datetime`).
  Use `null` to clear either binding independently. Selecting a DateTime
  column automatically chooses the date scale unless `scale` is explicit.
  Set `horizontal:true` for horizontal orientation.
- Apply `series_update`, `series_add`, `series_move` and `series_delete`
  in that order. Update indexes refer to the list before adding. Move
  accepts `{from_index,to_index}`. Delete accepts indexes in the resulting
  list or `"all"`. Indexes are zero-based. Deleting all leaves the card and
  both X bindings intact.
- Add and update take 1–20 entries with `name`, `type`, `y`, `y_max`,
  `color_field` and `size_field`. Each update also needs `index`.
  Omit a setting to keep its current value on update. Duplicate Y fields
  and `name:""` are valid. Pass `null` to clear a supported binding.
  New series default to `line` and use a field from Studio's add menu if
  `y` is omitted. On an output with no eligible Y fields, omit `y` or
  pass `y:null` to add a series with an empty Y binding.

Types are `line`, `area`, `spline`, `column`, `area_range`,
`area_spline`, `area_spline_range`, `bubble`, `scatter`, `waterfall`,
`error_bar`, `polygon`, `column_range`, `heatmap`. All accept `y` and
`color_field`. Use `y_max` on the three range types, `waterfall` or
`error_bar`. Use `size_field` on `bubble`. X and series bindings accept
integer, real or DateTime fields. Labels also accept text and Boolean.

A verified receipt identifies the port and card and includes fields, X,
orientation and ordered series. Each series has visibility, trace and point
counts, and up to eight plotted samples. `series_total` counts all series.
`series_truncated:true` means the receipt contains only the leading series
that fit the budget and omits fields and samples. `fields_total` counts all
source fields. `fields_truncated:true` flags omitted fields. When all series
fit, the budget prioritizes fields bound to X or a series and may shorten
the samples. Empty Y and empty sources produce
zero points. `return_to_scenario` defaults to true. Chart edits stay in the
open package's memory, with `package_saved:false`.

`VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_VARIABLE_PORT`,
`VISUALIZER_TREE_PORT`, `VISUALIZER_INACTIVE`, `VISUALIZER_CARD_NOT_FOUND`,
`VISUALIZER_CARD_REQUIRED` and `VISUALIZER_FIELD_UNAVAILABLE` identify
precondition failures. `CHART_SERIES_OUT_OF_RANGE` means an index was invalid.
`CHART_EXTRA_FIELD_UNSUPPORTED` means an extra field does not apply to the
chosen type. `CHART_HEATMAP_DATETIME_UNSUPPORTED` prevents a Studio 7.4.2
rendering failure. Inspect the original operation after
`CHART_CONFIGURATION_UNCONFIRMED` before applying any further changes.

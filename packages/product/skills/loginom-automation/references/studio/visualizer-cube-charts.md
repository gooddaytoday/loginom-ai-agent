# Embedded Cube charts

Use `dock_visualizer_cube_charts` on an existing Cube in a writable prepared Studio 7.4.2 scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id` and the active tabular `output_port` (for example `Output_Data-0`). Supply `view_guid` if the output has multiple Cube cards. Use `dock_visualizer_cube_layout` to create or configure a Cube with both row and column dimensions.

Select a chart with either zero-based `chart_index` (0–2) or exact `chart_title`. Most operations infer the target when only one chart exists. `read` without a selector lists all charts. `toggle` without a selector applies to all charts.

| `action` | Parameters and behavior |
| --- | --- |
| `read` | Returns chart titles, positions, types, settings, limits, series and axis ranges when available. `series_count` and `points_count` count only visible series and their points. The `series` preview retains original indices and visibility flags for legend commands, including hidden series. `series_total` counts all series in the snapshot; `series_truncated` flags omissions from the preview due to the reply budget. |
| `add` | Adds one chart, optionally with `title`. Studio allows up to three. |
| `rename` | Changes the target to `title` (1–200 characters). |
| `delete` | Confirms Studio's delete prompt for the selected chart and verifies that the chart and prompt are gone. |
| `toggle` | Requires `expanded: true/false`. |
| `move` | Requires `direction: left/right/up/down/rotate`. Directions unavailable in the current panel arrangement return `CUBE_CHART_UNAVAILABLE`. |
| `configure` | Changes only supplied settings. See below. |
| `legend` | `legend_action: show/hide/toggle/set_color/reset_color` takes `series_index`. Use `color: "#RRGGBB"` with `set_color`. Native `reset_color` confirms the rendered palette default, including when the series already renders in that color. `show_all/hide_all/invert` apply to the entire legend. |
| `interact` | Requires `interaction`. See below. |
| `export` | `format: png/jpg/jpeg/pdf/svg` (`jpeg` is normalized to `jpg`), optional `file_name` using 1–64 ASCII letters, digits, dots, underscores or hyphens, with no leading dot or consecutive dots. |

For `configure`, set `chart_type: lines/area/spline/columns/area_spline/scatter`, `series_position: columns/rows`, `show_totals` or `show_sublevels` (booleans), `facts` (up to 100 unique technical names, or `[]` to remove all chart facts), `tooltip_mode` (`group` shares a tooltip across all series at X, `single` shows one point, and `none` disables it), or `drag_mode: zoom/pan`. Use `limits: { series, points }` with one or both integer values in 1–1000. Both values are checked before opening Studio, so rejecting one leaves both settings intact. When a chart reports that its data exceed a limit, read `truncated_series`, `truncated_points` and the Studio `warning` in that chart's receipt.

For `interact`:

- `hover_tooltip` and `select_point` take `series_index` and `point_index` from the current chart. Bring the point into the visible plot area first. Hover reports the Studio tooltip text and its position inside the viewport, or `tooltip_visible: false` in `none` mode.
- `highlight_cell` Alt-clicks `row_index`, `col_index` in the current grid. Omit the selector for all expanded charts, or select one. Each `highlighted_charts` entry includes `chart_index`, `title`, `highlighted`, `skipped_hidden` and `plot_point` (null when skipped or unmapped). `pivot_cell` and the top-level `plot_point` identify the selection using the first highlighted point or the first mapped point if all were skipped. A missing cell or no mapped chart returns `CUBE_CHART_POINT_NOT_FOUND` before selection. Indices are zero-based.
- `zoom_box` and `pan_drag` take the requested resulting `axis_ranges: { x: [min,max], y: [min,max] }` in axis coordinates. `zoom_in`, `zoom_out`, `reset_y` and `reset_zoom` take no extra parameters. Interactions return observed ranges.

Image exports go to `artifacts/cube-charts/`. Check the returned relative path, byte count, SHA-256, `signature_verified` and `temp_cleaned`. The client validates the actual download and uses a new filename if one already exists.

Leaving `CubeView` in Studio 7.4.2 resets temporary legend visibility and zoom/pan. When chaining `legend` or `interact` (zoom, pan or selection) with `export` or `read`, pass `return_to_scenario: false` on every intermediate call to keep the same chart open. Pass `return_to_scenario: true` (the default) only on the final call if the user wants to return to the scenario.

For example, hide a series with `legend_action: hide`, `series_index: 0` and `return_to_scenario: false`, then call `export` with `return_to_scenario: true`. The PNG, JPG, PDF or SVG export uses the chart's current series visibility and zoom/pan before leaving. Successful receipts always report `package_saved: false`.

`CUBE_CHART_REQUIRED` means the chart selector is ambiguous. `CUBE_CHART_NOT_FOUND` means the requested chart is absent. `CUBE_CHART_LIMIT_REACHED` indicates three charts already exist. `CUBE_CHART_LIMIT_INVALID` and `CUBE_CHART_AXIS_INVALID` reject invalid inputs. `CUBE_CHART_UNAVAILABLE` covers disabled commands, suspended calculation or a collapsed/unavailable plot. `CUBE_CHART_FACT_NOT_FOUND`, `CUBE_CHART_SERIES_NOT_FOUND` and `CUBE_CHART_POINT_NOT_FOUND` identify unavailable targets. Missing cards, a missing prepared scenario, an inactive output, variable/tree ports and Studio preflight use the shared Cube refusals. Export failures use `CHART_EXPORT_DIRECTORY_INVALID`, `CHART_EXPORT_FILE_NAME_INVALID`, `CHART_EXPORT_INTERRUPTED` and `CHART_EXPORT_INVALID_SIGNATURE`. For `CUBE_RESULT_UNCONFIRMED`, inspect the original operation and Studio state before retrying.

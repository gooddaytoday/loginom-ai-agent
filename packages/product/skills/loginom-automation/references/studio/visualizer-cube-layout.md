# Cube layout in Studio

Use `dock_visualizer_cube_layout` in a prepared writable Studio 7.4.2 scenario. Supply a new `operation_id`, the prepared `document_id` and `workflow_id`, the source `node_id` and an active tabular `output_port`, such as `Output_Data-0`.

- `view_guid` selects an existing Cube on that port. With no GUID and one Cube, Studio uses that card. With several Cubes, provide the GUID.
- `create_if_missing` defaults to false for `read` and true for mutations. An explicit unknown GUID returns a refusal.
- `return_to_scenario` defaults to true. Use false to keep the target Cube open. Every successful receipt includes `package_saved: false`.

## Read

Use `action: "read"` for technical field names, labels, data types and free status, ordered axes with dimension sort and filter status, the facts axis, visible and hidden facts, the saved fact filter, display options, current widths and a window of the matrix. Check `hidden_fact_filter` even if the filtered aggregation is absent from the matrix. A hidden enabled filter can change totals. If visibility cannot be established, the flag is null and a warning is included.

Use zero-based `row_offset` and `col_offset` (both default to 0). `max_rows` defaults to 20 with a limit of 50. `max_cols` defaults to 10 with a limit of 20. Check `rows_total`, `cols_total`, the three truncation flags, and `warnings` before using the result. A `dim_chip_mismatch` warning means the model and dimension chips disagree. Use the model's field assignments.

Matrix rows, columns and cells use absolute zero-based coordinates and retain total markers on the headers. An in-range offset can move the pivot grid to load the requested window. Cells still outside the loaded window have `value_kind: "unavailable"` and set `cells_truncated: true`. Use `numeric_value` for a confirmed numeric raw value, including zero. A blank sum can mean a null value or a missing intersection. An absent intersection needs separate evidence from the model. A Cube with an unready source reports its Studio status. With recalculation paused, the returned matrix is the last rendered result.

## Configure

Use `action: "configure"` with any of `rows`, `columns` and `filters` as arrays of distinct technical field names in the desired order. Omitted axes keep their current assignments. To move a field between axes, supply the final order on both axes. `clear_all: true` starts with all three dimension axes empty. `facts_axis` selects `columns` or `rows` for facts. Use `transpose: true` to transpose the Cube.

`confirm_dependants` defaults to false. A transfer or removal that Studio says will affect dependent formulas or filters requires explicit confirmation. On `read` and `configure`, `fields_search` filters the returned fields by technical name or label and `fields_sort` orders them by label (`asc` or `desc`).

## Hierarchy and sort

For `action: "hierarchy"`, set `state` to `expand` or `collapse`. Choose a `scope` of `all`, `rows`, `columns`, `dimension` or `node`. With `dimension`, pass the technical `dimension` name. With `node`, pass `axis` (`rows` or `columns`) and the ordered `path` of display captions from the top level to the desired node.

For `action: "sort"`, set the technical `dimension` name and `order` (`asc`, `desc` or `original`).

## Display options

With `action: "options"` supply the settings to change.

- `totals` is `all`, `columns`, `rows` or `none`.
- `repeat_headers` and `hide_single_fact` set the corresponding header behavior.
- `column_width_mode` is `equal_facts` or `equal_columns`.
- `column_widths` takes `{col_index, width}` with absolute indices in the visible window. The receipt's width array starts at `column_widths_offset` (0 when omitted). `rows_panel_width` sets the row header area width. Widths are whole CSS pixels from 24 to 1000.
- `fields_panel_open` controls the Fields panel. `auto_calculate: false` pauses recalculation, and true resumes it.

## Refusals

- `VISUALIZER_SCENARIO_REQUIRED` requires the prepared scenario, `VISUALIZER_VARIABLE_PORT` and `VISUALIZER_TREE_PORT` require a tabular port, and `VISUALIZER_INACTIVE` requires an already active node and port.
- `VISUALIZER_CARD_NOT_FOUND` and `VISUALIZER_CARD_REQUIRED` require an existing or unambiguous card. `VISUALIZER_PREFLIGHT` means the Cube could not be safely entered or operated in the current Studio state.
- `CUBE_FIELD_UNAVAILABLE` and `CUBE_DUPLICATE_FIELD` reject absent or repeated field assignments. `CUBE_DEPENDANTS_CONFIRMATION_REQUIRED` asks for explicit authorization of Studio's stated effects.
- `CUBE_NODE_NOT_FOUND` requires a path identifying a single hierarchy node. `CUBE_WIDTH_INVALID` rejects a width or column reference the current Cube cannot accept.
- After `CUBE_RESULT_UNCONFIRMED`, inspect the original operation before applying further changes.

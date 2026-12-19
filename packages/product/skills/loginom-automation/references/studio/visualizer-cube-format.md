# Cube fact and axis header formatting

Use `dock_visualizer_cube_format` on an existing Cube card in a writable prepared Loginom Studio 7.4.2 scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id` and `output_port`. When several Cube cards share the output, supply `view_guid`. `return_to_scenario` defaults to `true`. The operation always reports `package_saved: false`.

- `action: "read"` returns `facts` and `dimensions`. Each fact display has its own `fact`, `agg` and `display`. Use the integer Studio enum values returned by read. Dimensions have a `dimension` name and come from the row and column axes. Settings include `name`, `label`, `data_type`, `align`, `negative_red`, `format_enabled`, `decimals`, `thousands_separator`, `currency`, `exponential`, `date_format`, `use_custom_format`, `custom_format` and `sample_result`. A null setting means it is inapplicable or unavailable in the current mode.
- `action: "configure"` accepts a nonempty `targets` array. Use each target once. A fact target requires `target_type: "fact"`, `fact`, `agg` and `display`. A dimension target requires `target_type: "dimension"` and `dimension`. The operation stages all changes before one Apply and checks the rendered grid and a fresh dialog read.
- Formatting applies to numeric and date elements. Facts support `align` (`left`, `center`, `right`). Numeric facts also support `negative_red`. Axis dimensions support the format options for their data type.
- Studio 7.4.2 reports `format_enabled: true` for individual numeric and date targets. A request with `format_enabled: false` returns `CUBE_FORMAT_UNSUPPORTED` before staging any change. Standard numeric options are `decimals` (nonnegative integer), `thousands_separator` (boolean), `currency` (string) and `exponential` (boolean). For dates, use the exact Studio preset in `date_format`, such as `DD MMMM YYYY` if offered.
- In `configure`, `sample_value` sets the Studio example for each requested numeric or date target. Use a nonempty string such as `"07.02.2025"` or a number. The corresponding entries in `facts` and `dimensions` return `sample_result`.
- `apply` defaults to true. Use `apply: false` for a draft preview. The tool cancels the dialog, confirms the live format, and returns the draft settings with `applied: false` and empty `rendered`. For a successful configuration, `applied` indicates whether Studio's Apply button was clicked.
- `custom_format` accepts a Studio mask such as `-0.0"p";(0.0)"n"`. The operation checks its validity and preview before Apply. Use `custom_format: null` or `reset_custom_format: true` to return to standard formatting. When switching to standard mode, Studio supplies defaults for settings that are no longer available from the custom format. A reset can be combined with standard settings for the same target.
- Omitted settings persist within the selected format mode. If an element is currently in custom mode, request a reset with any standard settings.
- `rendered` contains text from the current pivot grid for configured targets, plus `negative_red` for fact cells. A leading minus in the displayed text controls the negative class. For example, the mask above can render a positive value as `-12,0p` in red and a negative value as `(12,0)n` in the ordinary colour. Put the desired targets in the rendered area before configuring them. A paused or unrendered grid cannot confirm Apply.

| Refusal | Meaning |
| --- | --- |
| `CUBE_FORMAT_TARGET_NOT_FOUND` | Read the exact fact, aggregation and display for this card. |
| `CUBE_FORMAT_DIMENSION_UNAVAILABLE` | Place the dimension on a row or column axis. Filter-only and free dimensions are excluded. |
| `CUBE_FORMAT_UNSUPPORTED` | The data type, target, or Studio control cannot retain the requested setting. String and boolean types cannot be formatted. Dimensions have neither alignment nor negative colour. |
| `CUBE_FORMAT_INVALID` | Duplicate target, conflicting settings, invalid native mask or unavailable preset. |
| `CUBE_RESULT_UNCONFIRMED` | The rendered grid or a fresh dialog read could not verify the result. Inspect the original operation before attempting another change. |
| `VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_INACTIVE`, `VISUALIZER_TREE_PORT`, `VISUALIZER_VARIABLE_PORT` | The source must be an active tabular output of the prepared scenario. |
| `VISUALIZER_CARD_NOT_FOUND`, `VISUALIZER_CARD_REQUIRED` | Select the existing Cube card by GUID. |
| `VISUALIZER_PREFLIGHT`, `CUBE_FIELD_UNAVAILABLE` | The expected Studio surface or field was unavailable. |

Component coverage is CUBE-384–403, CUBE-410–426, CUBE-1008 and CUBE-1101–1106. See [Loginom Help](https://help.loginom.ru/userguide/visualization/cube/format-measures.html) for the controls and sample preview.

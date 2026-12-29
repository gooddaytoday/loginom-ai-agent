# Studio Operations: Visualizers — Table, Cube, Data Quality

Operations for Table, Cube, and Data Quality visualizers, cards, reports, formatting, filters, and exports.

| Area | Reference |
| --- | --- |
| Visualizers overview | [Open or configure a Table, Statistics, Data Quality, Chart or Cube](visualizers.md) |
| Table data | [Read pages, sort, filter and search](visualizer-table.md) |
| Table filter values | [Apply one condition from the filter dropdowns](#table-filter-from-a-dropdown) |
| Table layout and export | [Columns, Format and local XLSX/HTML](visualizer-table-layout-export.md) |
| Table cards and reports | [Manage Table cards and report placements](visualizer-table-manage.md) |
| Table details | [Details panel, row navigation and cell copy](visualizer-table-detail.md) |
| Table wizard preview | [Read the node wizard preview and adjust temporary columns](visualizer-table-wizard-preview.md) |
| Reports groups | [List direct cards, create groups and group selected cards](reports-groups.md) |
| Cube cards, reports, exports | [Manage Cubes and export summaries](visualizer-cube-manage.md) |
| Cube layout | [Read the matrix and configure axes, hierarchy, sort and display](visualizer-cube-layout.md) |
| Cube detail statistics | [Read and configure embedded statistics and histograms](visualizer-cube-detail-stats.md) |
| Cube detail records | [Read, configure and export detail tables and forms](visualizer-cube-detail-records.md) |
| Cube facts | [Configure facts, aggregations, displays and formulas](visualizer-cube-measures.md) |
| Cube formatting | [Read and configure fact displays and axis headers](visualizer-cube-format.md) |
| Cube filters | [Read and change dimension and fact filters](visualizer-cube-filters.md) |
| Cube charts | [Configure, interact with and export embedded Cube charts](visualizer-cube-charts.md) |
| Data Quality | [Configure, calculate and inspect quality statistics](visualizer-data-quality.md) |
| Data Quality cards/reports | [Manage Quality cards, reports and local XLSX/HTML exports](visualizer-data-quality-manage.md) |

## Table filter from a dropdown

Use `dock_visualizer_table_filter_picker` on an existing Table in a prepared writable scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id`, `output_port`, and the exact `view_guid`, plus one condition.

- `{"field":"Category","operator":"<","value":"Beta"}`
- `{"field":"Category","operator":"contains","value":"Alpha","replace_existing":true}`
- `{"field":"Quantity","operator":"between","lower":2,"upper":5}`
- `{"field":"Quantity","operator":"not_between","lower":3,"upper":6,"replace_existing":true}`

String operators are `<`, `<=`, `>`, `>=`, `<>`, `contains`, `not_contains`, `starts_with`, `not_starts_with`, `ends_with`, and `not_ends_with`. `Alpha`, `alpha` and `Alpha tail` are distinct choices. `case_sensitive` controls the applied string predicate and defaults to `false`.

`between` and `not_between` require a discrete Integer field and safe integers in `lower` and `upper`. Both values must be offered by their respective dropdowns and are selected in the requested slots. The operation reads both bounds back before confirming the dialog. For Quantity 1–7 the examples return 2, 3, 4, 5 and 1, 2, 7 respectively.

Each dropdown must be fully loaded and have exactly one record with the exact typed `Value` requested. Applying enables one condition in memory. An existing filter, including a disabled one, requires explicit permission to replace all its conditions with `replace_existing:true`. A missing, ambiguous or incomplete list causes the draft to be cancelled when the original dialog and its state can be verified. On success, use `condition`, `row_count`, `page`, `columns`, and `rows` to check the applied filter and result. `preview_truncated` indicates a partial preview. The operation returns to the scenario and leaves the package unsaved. Inspect an unconfirmed operation before repeating any change.

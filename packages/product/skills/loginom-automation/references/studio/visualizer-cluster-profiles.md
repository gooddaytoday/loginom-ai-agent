# Cluster Profiles

Use `dock_visualizer_cluster_profiles` for «Профили кластеров». Pass a fresh `operation_id`, the prepared `document_id` and `workflow_id`, and the exact `node_id`. Choose the Component card by `view_guid` if there is more than one. Set `create_if_missing: true` only when a new card is intended. An untrained card can return `ready: false` from `read` with `allow_untrained: true`.

`return_to_scenario` defaults to true. Before returning to the scenario, Dock reads the result and clears the matrix selection using Studio's native controls. This avoids the Studio 7.4.2 `GridController.RemoveColumnCls:438` error when reopening Visualizers. With `false`, the open card keeps the selection for follow-up comparison or detail actions. Inspect results in `output.data`.

- `read` returns the active axes, indicator, matrix, column IDs, panel and filter states. Read `Index` together with `DisplayName` from the row window. The total is represented as `@@Total` when Studio supplies that label. Set `max_rows` (up to 20) and `row_offset` for a bounded window. Check row and column counts before treating it as complete.
- `layout` accepts `axis: "cgpRows" | "cgpColumns"`, `filter_panel`, `comparison_panel`, `detail_panel`, and `heat_map`. Optional `column_menu: {column, command}` uses an actual column ID and `ascItem`, `descItem`, `clearItem`, `lockItem` or `unlockItem` where available.
- `layout.indicator` takes `cpitImportance`, `cpitHistogram`, `cpitMin`, `cpitMax`, `cpitMean`, `cpitSum`, `cpitStdDev`, `cpitRange`, `cpitNullCount`, `cpitNotNullCount`, `cpitUniqueCount` or `cpitClusterCenter`. The histogram indicator can disable the heat map.
- `filter` accepts `hide_unused` and `range: {target, enabled, min, max}`. The target is `cluster`, `column` or `cell`. Use the reported limits and set lower bounds at or below upper bounds. Studio's pressed range button corresponds to disabled editors.
- `compare` takes up to seven visible `cells: [{row, column}]` for one field, using row index or label and a column ID from the matrix. `scale` accepts `hsSizeScale`, `hsBarScale` or `hsNoScale`. Configure `null_bar`, `residue_bar`, `total_histogram` and `stacked` where the enabled controls support them. The output shows visible SVG layer counts. A NULL layer can exist with zero frequency.
- If Studio shows the Visualizers navigation error dialog (`msgbox-1`), Dock stops at `ml_inventory` with `AMBIGUOUS` and `cleanup_complete: false`.
- `detail` takes `mode: "dtBrowse" | "dtForm" | "dtStatistics"`. For `dtForm`, use `record: "first" | "previous" | "next" | "last"`. Read the output window for the selected subset.

Operate on prepared data. When Studio leaves a change unconfirmed, inspect the original operation and current card before another gesture.

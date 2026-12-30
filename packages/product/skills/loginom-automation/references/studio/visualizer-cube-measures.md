# Cube facts

Use `dock_visualizer_cube_measures` on an active tabular output in a prepared,
writable Studio 7.4.2 scenario. Supply `operation_id`, `document_id`,
`workflow_id`, `node_id`, `output_port` and `action`. When more than one Cube is available
on the output, select it by `view_guid`. `create_if_missing` defaults to false
and is available for `configure` and `add_calculated`.
`return_to_scenario` defaults to true. The tool returns `package_saved: false`.

## Read and configure

- `read` returns the ordered fact tree, including the built-in `CountCase`,
  source names, labels, types, calculated formulas and icons. Each aggregation
  and display in the tree is available. Its `enabled` flag reports selection. `case_filter` and
  `hidden_fact_filter` describe the actual filter and whether its aggregation
  is hidden. Set `include_matrix: true` to include a bounded matrix summary.
  `matrix.rows_truncated` flags samples shortened to fit the response.
  `facts_truncated` flags omitted disabled displays, inactive aggregations or
  whole facts. Enabled displays and edited facts are retained where space
  permits. The tool verifies the full native tree before shortening the
  response. Treat missing items in a shortened tree as unreported.
- `configure` accepts `facts`, a list of entries identified by their exact
  source `field` or `CountCase`. The entries target ordinary or built-in facts.
  Use unambiguous exact names in `fact_order` to place those facts first, in
  order. Other facts retain their relative order.
- Each entry can set `check_all` or `uncheck_all` before applying its explicit
  `aggregations`. Use `{agg, displays, display_order?}` for each aggregation.
  The order of the entries sets the leading aggregation order. `displays`
  lists exactly the enabled displays for that aggregation. `display_order`
  lists the displays to place first, including disabled displays.
- The eleven aggregation keys are `sum`, `count`, `avg`, `min`, `max`,
  `stddev`, `sum_sq`, `unique_count`, `null_count`, `first`, `last`.
  The built-in `CountCase` supports `count`. `datetime` excludes `sum` and
  `sum_sq`. `boolean` and `string` also exclude `avg` and `stddev`.
  `variant` supports only `count`, `unique_count`, `null_count`, `first` and `last`.
- The display keys are `value`, `pct_row`, `pct_col`, `pct_parent_row`,
  `pct_parent_col` and `pct_total`. An empty `displays` clears the checks.
  Hiding a fact retains its definition, settings and filter. Omitted facts
  keep their checks by default. `replace: true` hides omitted facts and a
  top-level `uncheck_all: true` clears checks before applying the supplied
  facts. Read the resulting filter and keep `hide_single_fact` intact.

## Calculated facts and deletion

- `add_calculated` takes `name`, `data_type` and `expression`.
  `label` defaults to the name. `agg_icon` accepts the aggregation keys plus
  `custom_value` (the default). `displays` defaults to `["value"]`.
  Studio 7.4.2 returns `CUBE_CASE_NAME_CONFLICT` for names matching
  `CountCase` or any existing fact, ignoring case. An edit excludes the
  fact being edited. A calculated fact can take the name of a free source
  column. Add the ordinary fact afterward to use both. In formulas,
  `Name` selects the calculated fact and `$Cols.Name` the source column
  (CUBE-235 and CUBE-236).
- `edit_calculated` takes the existing `name` and any of `new_name`,
  `label`, `data_type`, `agg_icon`, `expression` or `displays`. Omitted
  properties are preserved. Types are `none`, `boolean`, `datetime`,
  `float`, `integer`, `string` and `variant`.
- Adding or renaming a calculated fact to match a free source column can
  leave other calculated facts with unqualified references such as `Extra.Sum`
  empty. Renaming a referenced calculated fact can also leave dependants
  empty because Studio keeps their formulas as written. The tool lists
  the affected facts and refuses before applying unless
  `confirm_dependants: true` is supplied with user consent. The default is
  `false`. A confirmed change lists the affected facts in `warnings`.
- Use native Studio formulas. References include `Amount.Sum`,
  `CountCase.Count`, `Amount.Sum.Total.Shop`, `$Cols.Amount` and dimension
  properties such as `.Value`, `.Count`, `.IsTotal` and `.IsNull`. After
  `add_calculated` or `configure`, check the resulting values with
  `include_matrix: true` or `dock_visualizer_cube_layout`. Studio determines
  expression validity.
- `delete_fact` takes the existing `name`. For a shared name specify
  `is_custom: true` for the calculated fact or `is_custom: false` for the
  ordinary fact. Set `confirm_dependants: true`
  only with explicit user consent to the impact on dependent formulas or fact
  filters. Inspect `case_filter` and `case_filter_reset` after a confirmed deletion.

## Refusals

- `CUBE_AGGREGATION_UNSUPPORTED` means Studio cannot use the aggregation on
  that fact. `CUBE_FIELD_UNAVAILABLE` means the target is unavailable or
  its name does not identify a unique fact.
- `CUBE_FORMULA_INVALID` and `CUBE_CASE_NAME_CONFLICT` require correcting the
  expression or name. `CUBE_BUILTIN_FACT_PROTECTED` protects `CountCase`.
  `CUBE_DEPENDANTS_CONFIRMATION_REQUIRED` requires consent for the indicated
  dependent changes.
- `VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_VARIABLE_PORT`,
  `VISUALIZER_TREE_PORT`, `VISUALIZER_INACTIVE`,
  `VISUALIZER_CARD_NOT_FOUND`, `VISUALIZER_CARD_REQUIRED` and
  `VISUALIZER_PREFLIGHT` describe target or Studio availability failures.
  On `CUBE_RESULT_UNCONFIRMED`, inspect the original operation and actual
  Cube state before repeating any mutation.

Use [Cube layout](visualizer-cube-layout.md) to configure dimensions, axes
and calculation settings.

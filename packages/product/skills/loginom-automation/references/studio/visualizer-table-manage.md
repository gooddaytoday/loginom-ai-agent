# Table cards and Reports

Use `dock_visualizer_table_manage` in a writable Studio 7.4.2 workflow. Supply
a new `operation_id`, prepared `document_id` and `workflow_id`, observed
`node_id`, the exact tabular `output_port` (such as `Output_Data-0`), and `action`.
The tool works in the open package with `package_saved:false`.
`return_to_scenario` defaults to true.

## Cards

- `cards_list` lists cards on the port. Table cards have `kind:"Table"`.
  If `cards_truncated` is true, fewer than `cards_total` were returned.
- `card_create` adds one new Table even when the port already has cards. It
  accepts an optional `name` and returns the new `view_guid`.
- `card_rename` takes `name` and a Table `view_guid`. Names are nonblank
  and at most 200 characters. `card_clone` returns `cloned_view_guid`.
- `card_copy`, `card_cut`, and `card_delete` accept one `view_guid` or
  `view_guids` with 1–40 distinct Table GUIDs from the port.
- `card_paste` uses Studio's clipboard. `target_node_id` and
  `target_output_port` default to the source arguments. It returns
  `pasted_view_guids`. Cut moves the originals when pasted. An empty buffer
  returns `TABLE_CLIPBOARD_EMPTY`. Another visualizer kind or an incompatible
  output returns `VISUALIZER_INCOMPATIBLE_OUTPUT`.
- `card_delete_all` deletes every Table on the requested port and returns
  `deleted_total`. Tables on other ports and other kinds are outside its scope.

For single-card operations, omitting the GUID works only when the port has
one Table. Use the GUID from creation or listing when several Tables exist.

## Reports

Give the source Table `view_guid` and, to disambiguate a placement, its exact
`group_path`. Pass `[]` for «Без группы». Paths have up to 12 nonblank
segments of at most 120 characters each.

- `report_add` adds the placement. It defaults to `group_path:[]` and
  `create_groups:true`. With `create_groups:false`, a missing group returns
  `TABLE_REPORT_GROUP_NOT_FOUND`. Existing placement is reported by
  `already_in_group`.
- `report_show` returns the confirmed placement and its Table report inventory.
- `report_rename` renames the report and synchronizes the source card name.
- `report_reload` rereads report data. If Studio 7.4.2 disables
  `btnReloadViewData`, it returns `NOT_APPLIED / VISUALIZER_PREFLIGHT`.
- `report_delete` removes only the placement and confirms
  `source_card_retained:true`. Use `card_delete` for the source visualizer.

Use a new request only after inspecting a `TABLE_MANAGE_UNCONFIRMED` receipt
and confirming the current card or report state. See
[Table layout and export](visualizer-table-layout-export.md) for XLSX/HTML.

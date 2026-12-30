# Studio · BigQuery

Use writable Studio 7.4.2 and synthetic data. For `dock_connection_bigquery`, pass `document_id`, `workflow_id`, a fresh `operation_id`, and the base card GUID as `connection_id`. Saving needs separate authorization.

## Card

- Find BigQuery with `dock_connection_ui(inspect_workbench)`. Create with `create_blank(provider_name:"BigQuery")` and retain its GUID.
- `read` opens and closes an inactive card. `update` applies `settings` and verifies them after reopening. `cancel` verifies discard. `keep_then_discard:true` checks «Нет» before «Да». Initial cancel leaves the blank card.
- Use `dock_connection_manage` for `list`, `clone`, `rename`, `reset_label`, `read_access`, explicit `set_access`, and `delete(confirm_delete:true)`. `dock_connection_selection(preview_delete_prompt)` previews deletion. With known consumers, `force_delete:true` needs explicit intent.

| Settings | Use |
| --- | --- |
| `project`, `label_mode`, `label`, `reset_label`, `comment` | `projectId[:datasetId]`. Entering a label selects manual mode. For the provider name use `reset_label:true` in manual mode. |
| `email`, `key_path` | Synthetic email and path of an existing storage fixture without usable credentials. JSON permits empty email. |
| `system_trust`, `ca_path` | Change CA with trust off, verify, then enable trust separately. `BIGQUERY_CA_SYSTEM_TRUST` refuses both a path and `""` when trust is on or being enabled. Omitting `ca_path` preserves it. |
| `google_drive`, `quote_names`, `clear_pool`, `single_session`, `busy_timeout` | Change pool cleanup with pooling enabled and wait with single-session mode on (0–2073600 seconds). Studio can persist `null` as 0. |

For the picker pass `file_picker:"key_path"` or `"ca_path"` with the path in `settings`. P12 switches the filter. Use `cancel_file_picker:true` with `cancel`. Readback gives configured flags. Studio validation uses `BIGQUERY_STUDIO_*`.

## Explicit network requests

For an explicitly requested test or connection, use `test` or `connect` with `allow_network:true` and `scope:"wizard"` or `"list"`.

- BQ-60–61. Use `update` on an empty card or wizard `connect(validate_before_connect:true)` to observe missing fields before Connect.
- BQ-62–63,72. Wizard `test` accepts draft `settings` and discards by default. Pass `after_test_comment` to apply after the native result. Check `settings_applied` and readback.
- BQ-64–66,81. Compare wizard and list `connect` or list `test` on the same GUID. `simba_driver_missing` requires the observed native E041 diagnostic. List scope checks status 3 and neighbors. `closed_unverified` records wizard closure.

## Scenario

- Use `dock_connection_card(add_reference)` and `dock_connection_ui(add_derived)` with `connection_id`. Inspect with `dock_connection_ui(inspect_scenario_connections)`. `repair_reference` takes `node_id` and `target_connection_id`. For `delete_reference`, select one reference, pass `node_id` and `confirm_delete:true`, and check `removed_link_ids`.
- BQ-90/104. Select the derived node with `dock_canvas_nodes_view(select_nodes,node_ids)`, then `show_inspector` and `dock_canvas_nodes_inspector(read,node_id,include_types:true)` for the read-only property tree. BigQuery `read(node_id)` reports `variable_controls` for 22 elements. Use `dock_variables_mapping(kind:"mapping",port:0)` for the derived variable input. Probe `project_variable:"VarPath"` with `cancel`, bind with `update`, or use `null` for the literal. Check `bound_fields`; for `reset_derived` pass the current base `expected_project`.
- BQ-91/93/94. `read(open_via:"palette")` opens the base wizard from the scenario tree and cancels. For the tree route use `dock_canvas_nodes_palette_navigation(open_entry,section:"connections",path:["Текущий модуль",currentLabel],guid:connection_id)`. For the icon route, select the exact node and pass `open_origin(node_id,origin_marker:"reference")` or `"inheritance"`. Check `origin_verified`.
- Check `read_access` around `dock_submodel_structure` collapse or expand. Collapse promotion needs explicit permission.

## Consumers

Select the exact node. `inspect_consumer(node_id,consumer)` discards draft changes. Use `expected_project` only for an address comparison and `missing_source:true` after loss. For an occupied input pass its `link_id` as `replace_link_id` to `link_consumer(source_node_id,node_id)`.

- BQ-115/116. `apply_import(consumer:"import",import_query:"SELECT 1",import_ignore_errors:true|false)` requires the linked inactive source. Check `query_verified`, `import_mode`, `ignore_errors.value` and the link after reopen. For a draft preview use `inspect_consumer(import_mode:"sql",import_ignore_errors:true|false)`. After an explicitly authorized attempt, observe `dock_workspace_observe(scope:"graph")` and `dock_processes_panel(show/inspect)`. Open the variables output with `dock_preview_panel(open,node_id,port_kind:"variables")`, then `select_tab(tab_title:"Статус выполнения")` if present. Compare port states, process rows and preview status in each flag setting.
- BQ-127/128. For SQLite ↔ BigQuery export replacement, also pass `sqlite_connection_id` and `previous_source_node_id` to `link_consumer`. `apply_export(consumer:"export")` checks retained mode 5 and mode 2, then reopens after applying. Pass `export_mode:0` to apply append. A native empty-mapping refusal returns `BIGQUERY_EXPORT_MAPPING_REQUIRED`. After returning to SQLite, `inspect_consumer(consumer:"export",sqlite_connection_id)` reads modes 2 and 5. For a variable draft use `export_variable:"ExportTypeVar"` =5 with `check_export_next:true`; `return_to_manual:true` restores radio controls.
- BQ-137. `inspect_consumer(consumer:"sql_script",script_tab:"fields"|"variables")` reports available tabs and controls. `script_modes` previews `run_each_row`, `split_query` and `ignore_errors`. Compare with a table input connected.

Inspect the original operation after `AMBIGUOUS`.

# MS SQL Server consumers in Studio

Use `dock_connection_mssql_consumer` in a prepared writable Studio 7.4.2
scenario. Supply `operation_id`, `document_id`, `workflow_id`, the consumer's
`node_id` and `kind` (`import`, `export` or `script`).

- Use `dock_connection_card(add_reference)` to add a reference to the source
  card. Identify it and its outgoing edges with
  `dock_connection_ui(inspect_scenario_connections)`.
- Use `link` with `source_node_id` of the reference. The consumer's
  Connection input must be free. It returns the verified `link_id`.
- Use `preview_unlink` to open and cancel the single-edge confirmation or
  `unlink` to confirm it. Pass both `source_node_id` and `link_id`. To switch
  a single consumer, unlink the old edge, link the new reference, then inspect
  the new path. For an existing reference, `repair_reference` can change its
  card and check that all original consumers remain bound.
- `inspect` reads the consumer's path state and activation availability.
  Pass the exact synthetic `expected_address` to compare it without returning
  the address. `none`, `configured` and `error` describe the visible control.
- On import, `import_mode` selects `table` or `sql` in the draft. It reports
  whether the SQL editor is visible. Supply a synthetic `import_table_name`
  to open the filter from table mode when the source is missing or in error.
  The result counts visible filter rows and reports the filter's Connect
  control availability.
- `activate_import` explicitly clicks Activate in the import wizard. Supply
  the MSSQL `source_node_id` and an exact nonempty synthetic `expected_address`.
  It verifies the current binding and reports an observed Error state. It
  cancels an owned login prompt without entering credentials. A prompt or
  timeout alone is insufficient to confirm a failed connection.
- On export, `export_mode` selects a manual mode from 0 to 5. Alternatively,
  `export_variable` selects an existing synthetic variable by exact name.
  The result includes batch size, commit interval and Create Table availability.
- On a script, `run_for_each_row` changes the row-wise switch and reads the
  transaction policy. On import or export, `ignore_errors` operates on the
  visible error-handling switch when present.

Wizard changes are discarded on close. These actions never click Done, Save,
Create Table, or a command that runs SQL. Read status separately with
`dock_preview_panel(open)` on the variables output. Use `port_index:1` for
import and `port_index:0` for export. Close it with
`dock_preview_panel(set_placement)` and `placement:"close"`.

# Studio · BigQuery

Use a prepared writable Studio 7.4.2 scenario and synthetic files in the test storage. Pass current `document_id`, `workflow_id` and a fresh `operation_id`. Changes stay in memory.

## Card

- `dock_connection_ui(inspect_workbench)` locates BigQuery. Call `create_blank` with `provider_name: "BigQuery"` and keep its `connection_id`. For `dock_connection_bigquery`, pass this GUID even when an original and clone have identical labels.
- `read` opens and closes the inactive card. `update` applies `settings` and reopens the same card to verify them. `cancel` verifies that the applied values survived discarding the draft. With `keep_then_discard: true`, it checks «Нет» before «Да». Cancelling initial setup leaves the blank card.
- Use `dock_connection_manage` for `list`, `clone`, `rename`, `reset_label`, `read_access`, explicit `set_access`, and `delete` with `confirm_delete: true`. `dock_connection_selection(preview_delete_prompt)` checks and cancels the delete question. Escalate to `force_delete: true` only if deleting a card with known consumers was explicitly requested.

| Settings | Use |
| --- | --- |
| `project`, `label_mode`, `label`, `reset_label`, `comment` | `projectId[:datasetId]`. Entering a label selects manual mode. For the provider name use `reset_label: true` in manual mode. |
| `email`, `key_path` | Synthetic email and path of an existing storage fixture without usable credentials. Email can be empty for JSON. |
| `system_trust`, `ca_path` | Apply a new CA path or clear with `""` only while trust is off. Apply and verify CA before enabling trust in a separate call. `BIGQUERY_CA_SYSTEM_TRUST` refuses both a path and an empty reset if trust is already on or being enabled. Omitting `ca_path` preserves it. |
| `google_drive`, `quote_names`, `clear_pool`, `single_session`, `busy_timeout` | Change pool cleanup with pooling enabled. Change wait with single-session mode on (0–2073600 seconds). Studio can persist a blank wait (`null`) as 0. |

For a storage dialog, pass `file_picker: "key_path"` or `"ca_path"` with the exact fixture path in `settings`. P12 switches the filter. With `cancel` and `cancel_file_picker: true`, the picker is cancelled after confirming the row and path. Readback returns configured flags for email, key and CA. File contents stay unread. Native validation reports `BIGQUERY_STUDIO_*` categories.

## Explicit network requests

Only for a user-requested test or connection on an authorized fixture, use `action: "test"` or `"connect"` with `allow_network: true` and `scope: "wizard"` or `"list"`. The general connection tools retain their external connection guard. On refusal before dispatch, expect `CONNECTION_EXTERNAL_TEST_BLOCKED` or `CONNECTION_EXTERNAL_ACTIVATION` when intent is missing.

- BQ-60–61. Use `update` on an empty card to check validation, or wizard `connect` with `validate_before_connect: true` for the two missing fields followed by Connect in that wizard.
- BQ-62–63,72. Wizard `test` can accept draft `settings`. It discards by default. Pass `after_test_comment` to edit and apply after the test result. Check `settings_applied` and readback.
- BQ-64–66,81. Compare wizard `connect` with list `connect` or `test` on the same GUID. `network_result: "simba_driver_missing"` requires the observed native E041 diagnostic. The list also verifies status 3 (`error`) on the target and checks neighboring statuses. `closed_unverified` reports wizard closure without connection proof. A successful tool receipt confirms the observation. It never certifies working SQL or access to Google.

## Scenario

- Use `dock_connection_card(add_reference)` and `dock_connection_ui(add_derived)` with `connection_id`. Read `inspect_scenario_connections` before and after changes. `repair_reference` takes the reference `node_id` and `target_connection_id` and preserves consumers.
- Select the exact derived node via `dock_canvas_nodes_view(select_nodes, node_ids)`. Pass its `node_id` and base `connection_id` to `read`, `update`, `cancel` or `reset_derived`. For reset supply `expected_project` read from the base. For properties use `dock_canvas_nodes_inspector`.
- On the derived `Input_Var-0`, use `dock_variables_mapping` with `kind: "mapping"` and `port: 0` to inspect or add mapped variables. `update` accepts `project_variable: "VarPath"` or `null` to return to the literal editor. Verify `bound_fields` and literal readback.
- `link_consumer` takes the base `connection_id`, the BigQuery `source_node_id` and consumer `node_id`. For an occupied input pass the observed `replace_link_id`. For `delete_reference` select one reference, pass its `node_id` and `confirm_delete: true`, and check `removed_link_ids`.
- For `dock_submodel_structure(collapse, node_ids)` and `expand, node_id`, compare `read_access` before and after. Obtain explicit permission for Studio's automatic private-to-protected promotion on collapse.

## Consumer preview

Select one consumer and call `inspect_consumer` with its `node_id`, the base `connection_id` and `consumer`. Use `expected_project` for an equality check or `missing_source: true` after loss. Its observed `link_id` identifies an existing line for replacement. Changes are discarded.

- `import` uses `import_mode: "sql"` or `"table"` and optional `import_ignore_errors`.
- `export` uses `export_mode` (0–5, Studio must enable it), or `export_variable: "ExportTypeVar"`. With the value 5 use `check_export_next: true` for the native rejection. `return_to_manual: true` checks the restored radio state.
- `sql_script` uses `script_tab: "fields"` or `"variables"` and optional `script_modes` (`run_each_row`, `split_query`, `ignore_errors`). It reads transaction block size and control availability.

Use the original operation for inspection after `AMBIGUOUS`. Persistence requires a separate authorized save and fresh preparation after reopening.

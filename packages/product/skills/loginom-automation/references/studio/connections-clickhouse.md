# ClickHouse connections

In Studio 7.4.2, use `dock_connection_clickhouse` with a fresh `operation_id` plus `document_id` and `workflow_id` from `dock_prepare`. Use the root scenario for card actions and a writable package for edits and consumer wizards. Success returns `package_saved: false`.

| Action | Behavior |
| --- | --- |
| `create` | Add one card with optional settings. Omit the selector. |
| `read` | Read fields and SSL. `include_properties` adds inspector rows. `include_controls` adds policy, hidden pool, character-set and variable selector availability. |
| `update` | Apply settings and reopen the same card to verify them. |
| `cancel` | Discard a trial and verify the original settings. `verify_stay_open: true` first answers “No” and checks the pending changes. |
| `test` | Test from the wizard or `scope: "list"` on an inactive card. Wizard tests return `tested_settings` and the restored settings. Use `cluster_probe: true` in wizard scope to explicitly request a cluster list. Failure returns an error category and whether the cluster field remains editable. |
| `connect` | Wizard scope tests first by default and activates only after the test passes. Wizard settings may include `connection_string` and `connection_timeout`. With `verify: false` or list scope, an activation flag gives `live_verified: false`. Explicit `verify: true` requires wizard scope. |
| `disconnect` | Deactivate the target from the list. |
| `resize` | Resize the wizard in both directions, verify the draft fields and discard the trial. |
| `ssl_files` | Open and cancel all three TLS file pickers and verify unchanged paths. |
| `inspect_visibility` | Read `current_module` and `other_module` in the active scenario tree for a card GUID. Prepare the neighboring module or enter and prepare the owner's submodel before reading. |

Select by `connection_id` or exact `label`. Prefer GUIDs for changing or duplicate labels. Opening an active card requires `allow_deactivate: true` and reports `deactivated_for_edit`. Use `dock_connection_manage` to list, rename, reset, clone, manage access, confirm deletion or deactivate all. Use `dock_connection_selection` with `preview_delete_prompt` to preview and cancel deletion. Save or reopen on request.

## Settings

| Field | Values |
| --- | --- |
| `connection_string` | Full address such as `host:9440:database`. Exclude credentials and control characters. |
| `label_mode`, `title`, `comment` | `auto` or `custom`, title up to 5,000 characters, multiline comment. A title selects custom mode. `allow_empty_title: true` permits a blank title. `refresh_title: true` resets a custom title to ClickHouse. Automatic titles follow the address after blur. |
| `login`, `login_prompt`, `cluster` | Login, prompt flag and literal cluster name. Direct entry avoids a cluster lookup. |
| `local_timezone`, `system_tables`, `quote_names` | Booleans. `without_client` is read-only. |
| `compression` | `none` or `lz4`. |
| `send_timeout`, `recv_timeout`, `connection_timeout`, `busy_timeout` | Whole seconds from 0 to 2,073,600. Edit the busy timeout when enabled. `single_session` can change its availability. |
| `lock_timeout` | `default`, `infinite`, or 0 to 2,147,483,647 seconds. See CH-78 below. |
| `ssl` | `use_ssl`, `cert_check_mode` (`disable` or `full`), `ca_cert_path`, `client_cert_path`, `client_key_path`. Test explicitly to check files or the server. `cancel_ssl: true` discards and verifies the child draft. |

Use `connection_dialog` with `inspect`, `apply` or `cancel`. Apply needs `server` and `database` (empty to omit), with no direct address. Studio may split `host:9440:db` into `host` and `9440`. Reopening in the same wizard may show cancelled values.

## Consumers

Use node IDs from a fresh graph observation. Supply `target_node_id` and `reference_node_id` for all consumer actions.

- `inspect_consumer` reads the loaded wizard without activation. Pass `expected_address` to verify the current address, including after updating a linked card. An orphaned link reports `missing`. For import, optional `table_filters` with `tables` and `fields` probes the empty offline table view, then discards the draft. For export, `data_linked` confirms the edge. Verify row count separately on its upstream output.
- `replace_consumer_link` takes the orphan's `old_reference_node_id`, a ClickHouse `reference_node_id`, and its `expected_address`. For each occupied input, run it after deleting the original card. Omit the old ID for a free input. It checks the card address before the drag, then verifies the edges and loaded wizard address.
- `configure_import` takes `expected_address`, `sql` and optional `ignore_errors`. It applies and reopens the SQL draft with no query or preview execution.
- `read_import_status` reads the import's status output without activation. It reports an inactive output, or `error_code` and a category for a nonzero code. `ErrMsg` stays in Studio. Run the node separately via `dock_scenario_execution` only with explicit permission for external effects.

## Secrets and recovery

For `auth.password_ref`, `ssl_key_password_ref` or `prompt_auth.password_ref` use `{"env":"LOGINOM_CH_SECRET_EXAMPLE"}` or `{"file":"relative/path"}`. Use regular UTF-8 files under `LOGINOM_CH_SECRETS_DIR`, up to 4,096 bytes, without NUL, CR or LF. Set `prompt_auth.action` to `"submit"` with a reference and optional login, or `"cancel"`. Unanswered prompts are cancelled. Applied flags confirm entry only. Policy may block disabling prompts or editing passwords.

If “Done” leaves the wizard open or the effect is uncertain, inspect the original `operation_id` and target before retrying.

CH-78 returns `FAILED` for an isolated 0 → `null` after verified readback and cleanup, with `CLICKHOUSE_LOCK_TIMEOUT_ZERO_NOT_APPLIED`, `effect_possible: true` and `connection_id`. In the same session, read by GUID and update to 1 if requested. A reopened 0 succeeds. Shutdown may report `AMBIGUOUS_OPERATION` after repair.

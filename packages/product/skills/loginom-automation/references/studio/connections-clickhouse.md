# ClickHouse connections

Use `dock_connection_clickhouse` in a writable root scenario prepared by `dock_prepare` in Loginom Studio 7.4.2. Supply a fresh `operation_id` and the prepared `document_id` and `workflow_id`. The tool applies changes to the open package in memory and returns `package_saved: false`.

## Actions

| Action | Behavior |
| --- | --- |
| `create` | Add a ClickHouse card. Supply optional settings without a selector. |
| `read` | Read current settings. Use `include_properties: true` for inspector rows and `connection_dialog: {"action":"inspect"}` to see the address dialog's interpretation. Inspector values outside the safe set are redacted. |
| `update` | Change the supplied fields and reopen the card to verify the applied settings. |
| `cancel` | Try settings and discard them. `verify_stay_open: true` first answers “No” and checks the wizard remains open with the edits, then closes it and verifies the original settings. |
| `test` | Check the current connection or try temporary settings in `scope: "wizard"` (default). The result includes `test_passed` and, on failure, `test_error_category`. Wizard tests return `tested_settings` and the restored `settings`. `scope: "list"` tests a selected inactive card without edits. |
| `connect` | Wizard scope tests the connection first and activates it only after Studio reports success. Explicit `verify: true` requires wizard scope. `verify: false` or `scope: "list"` confirms the activation flag and reports `live_verified: false`. Studio can set the flag even on a closed port. |
| `disconnect` | Deactivate the target card from the list. |

For existing cards supply exactly one of `connection_id` (Studio GUID) or the exact `label`. Prefer the GUID when labels can change or match multiple cards. Opening an active card requires `allow_deactivate: true`. This authorizes deactivation before opening the wizard, including for reads and cancel. Check `deactivated_for_edit` in the receipt. Use the existing list tools for inventory, clone, access, rename, and deletion.

## Settings

Pass changes in `settings`.

| Field | Values |
| --- | --- |
| `connection_string` | Full address as Studio expects it, e.g. `host:9440:database`. Use direct entry when the full address is known. Exclude credentials and control characters. |
| `label_mode`, `title`, `comment` | `auto` or `custom`, title up to 5,000 characters, multiline comment. A title selects custom mode. Top-level `allow_empty_title: true` permits an empty title. `refresh_title: true` resets the custom title to ClickHouse. The automatic title follows the address after the address field loses focus. |
| `login`, `login_prompt`, `cluster` | Login, whether to prompt, and a literal cluster name. The tool uses direct cluster input to avoid opening the server-backed list. |
| `local_timezone`, `system_tables`, `quote_names` | Booleans. `without_client` is read-only. |
| `compression` | `none` or `lz4`. |
| `send_timeout`, `recv_timeout`, `connection_timeout`, `busy_timeout` | Whole seconds, 0 to 2,073,600. Default send/receive is 120, connect is 20. Edit `busy_timeout` only when Studio enables it. Toggling `single_session` off can disable it. |
| `single_session`, `lock_timeout` | Boolean and `default`, `infinite`, or 1 to 2,147,483,647 seconds. Studio displays 2,147,483,647 as infinity. |
| `ssl` | Object with `use_ssl`, `cert_check_mode` (`disable` or `full`), `ca_cert_path`, `client_cert_path`, and `client_key_path`. The returned `summary` is read-only. Path existence and certificate validity are checked by a connection test. |

Top-level `connection_dialog` supports `inspect`, `apply`, and `cancel`. Supply both `server` and `database` explicitly when applying. To omit the database, pass an empty string. With `host:9440:db` the Studio dialog may show `host` and `9440`. Reopening it in the same wizard may show cancelled edits. The tool checks both dialog fields and the resulting full address. Supply either the direct address or a dialog apply.

## Secrets and recovery

Use only indirect references for passwords. Pass `auth.password_ref` for the wizard, top-level `ssl_key_password_ref` for the TLS key, and `prompt_auth: {"action":"submit","password_ref":{...}}` for the test prompt. Prompt submit can include `login`. Use `{"action":"cancel"}` to decline the prompt. Without a prompt answer, the tool cancels a visible test prompt.

A reference is `{"env":"LOGINOM_CH_SECRET_EXAMPLE"}` or `{"file":"relative/path"}`. Files must be regular UTF-8 files of at most 4,096 bytes under the configured `LOGINOM_CH_SECRETS_DIR`, without NUL, CR, or LF. Keep raw passwords out of tool arguments and addresses. A masked field does not prove a password is stored. The `*_applied` flags confirm entry into an editor only. If Studio disables password saving, setting a wizard password or turning off the prompt returns `CLICKHOUSE_PASSWORD_SAVE_DISABLED`.

If Studio keeps the wizard open after “Done”, or the outcome is otherwise uncertain, inspect the original `operation_id` and the target card before retrying.

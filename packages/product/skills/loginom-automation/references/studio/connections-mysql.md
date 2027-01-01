# MySQL connections

Use `dock_connection_mysql` in a writable root scenario prepared by `dock_prepare` in Loginom Studio 7.4.2. Supply a fresh `operation_id` and the prepared `document_id` and `workflow_id`. The tool edits the open package in memory and returns `package_saved: false`.

## Actions

| Action | Behavior |
| --- | --- |
| `create` | Add a MySQL card (`MySQLUniDACDBConnectionWizard`). Supply optional settings without a selector. |
| `read` | Read current settings. Use `include_properties: true` for inspector rows (`Настройка кавычек` and safe booleans; other values redacted) and `connection_dialog: {"action":"inspect"}` to see how the dialog splits the address. |
| `update` | Apply supplied fields and reopen the card to verify them. |
| `cancel` | Try settings and discard them. `verify_stay_open: true` answers “No” first and checks the wizard stays open with the edits, then closes it and confirms the original settings. |
| `test` | Test current settings or a trial patch in `scope: "wizard"` (default), returning `test_passed`, optional `test_error_category`, `tested_settings`, and restored `settings`. `scope: "list"` tests an inactive card without edits. |
| `connect` | Wizard scope tests first and activates only after success. Explicit `verify: true` requires wizard scope. `verify: false` or `scope: "list"` sets the flag only and reports `live_verified: false`. Studio can show `on` even on a closed port. |
| `disconnect` | Deactivate the target card from the list. Accepts both `off` and a quick transition to `untested`. |
| `delete` | Delete or cancel deletion of one card from the list. Supply exactly one of `confirm_delete: true` or `cancel_delete: true`. Confirmed delete requires `private` or `protected` visibility, checks scenario consumers and submodels, and fails closed with `MYSQL_HAS_CONSUMERS`, `MYSQL_CONSUMERS_UNVERIFIABLE` (including `internal`, `public`, or unreadable visibility), or `MYSQL_DELETE_UNAVAILABLE`. |

For existing cards pass exactly one of `connection_id` (Studio GUID) or exact `label`. Prefer the GUID when labels are duplicated or derived from the address. Opening an active card requires `allow_deactivate: true`; check `deactivated_for_edit` in the receipt.

## Settings

Pass changes in `settings`.

| Field | Values |
| --- | --- |
| `connection_string` | Direct entry as `host[:port][:database]`. Exclude credentials and control characters. A single space is preserved literally as an automatic title. |
| `label_mode`, `title`, `comment` | `auto` or `custom`, title up to 5,000 characters, multiline comment. Supplying `title` selects custom mode. `allow_empty_title: true` allows an empty title (Studio sets `MySQL`). `refresh_title: true` resets a custom title to `MySQL` and keeps custom mode. |
| `login`, `login_prompt`, `without_client` | Login, whether to prompt, and editable Direct mode (`without_client: true` bypasses the client library). |
| `system_tables`, `quote_names`, `clear_pool` | Booleans. Change `clear_pool` in pool mode. |
| `wait_timeout_transaction` | Whole seconds, 1 to 31,536,000 (default 30) on writes. Existing out-of-range values such as `0` or `31536001` can still be read. |
| `single_session`, `busy_timeout`, `connection_timeout` | Boolean and whole seconds, 0 to 2,073,600 (default connect 20). `busy_timeout` is edited only when Studio enables it. |
| `lock_timeout` | `default` (`-1`), `infinite` (`2147483647`), or 1 to 2,147,483,647 seconds. Reads accept `null` when Studio left the field blank. |
| `ssl` | `use_ssl`, `cert_check_mode` (`disable`, `ca_only`, or `full`), `ca_cert_path`, `client_cert_path`, `client_key_path`. Returned `summary` is read-only. Turning SSL off keeps stored paths. |

For `create` and `update`, Studio locks `clear_pool` when the resulting mode is single-session and keeps the original flag. Create starts with `clear_pool: false`. Changing the flag in that mode returns `MYSQL_POOL_MODE_REQUIRED` before applying settings. To change it and finish in single-session mode, first apply `single_session: false` with the desired `clear_pool`. Then apply `single_session: true` in a separate update. Omitting `clear_pool` or repeating the original value preserves it.

Top-level `connection_dialog` supports `inspect`, `apply`, and `cancel`. Supply both `server` and `database` explicitly for `apply` (use `""` for no database). Rejects empty `server` with nonempty `database` because Studio writes `null:<database>`. For a three-part address (`host:3306:db`), Studio's dialog shows `host` and `3306` and drops the third part; use direct `connection_string` entry instead. Reopening the dialog in the same wizard can retain cancelled edits, so the tool verifies both fields and the resulting address.

## Secrets and recovery

Use only indirect references: `auth.password_ref` for the wizard password, top-level `ssl_key_password_ref` for the TLS key password, and `prompt_auth: {"action":"submit","password_ref":{...}}` (optional `login`) for the test prompt. Use `{"action":"cancel"}` to decline the prompt. Without `prompt_auth`, the tool cancels a visible prompt.

Each reference is `{"env":"LOGINOM_MYSQL_SECRET_EXAMPLE"}` or `{"file":"relative/path"}`. Files must be regular UTF-8 files of at most 4,096 bytes under `LOGINOM_MYSQL_SECRETS_DIR`, without NUL, CR, LF, or ESC. Keep raw passwords out of tool arguments and addresses. When Studio disables password saving, setting a password or disabling `login_prompt` returns `MYSQL_PASSWORD_SAVE_DISABLED`. Masked fields never prove stored credentials.

If an outcome is uncertain (`MYSQL_UNCONFIRMED`), inspect the original `operation_id` and target card before retrying.

# Oracle connections in Studio 7.4.2

Use a fresh `operation_id` and the writable root scenario's `document_id` and `workflow_id`. Clear filters before edits. Save only on request, then reopen and verify by GUID.

## Card

Call `dock_connection_oracle` with `action` and `connection_id`. Omit `connection_id` for `create`.

| Action | Arguments and verification |
| --- | --- |
| `create` | Adds a blank Oracle card. Use its GUID to configure it. |
| `read` | `inspect_tns: true` counts OCI aliases. From pooled mode, `inspect_busy_timeout: true` checks editability on open, return to pool, and reopen. |
| `update` | Applies `settings` and reopens. Use `allow_empty_address: true` with consent. `test_oci_before_apply: true` applies the `SYNTHETIC_TNS` draft only after an OCI client-load error. |
| `cancel` | Discards draft `settings`. `keep_then_discard: true` first verifies declining Close keeps the draft. |
| `test` | Default `scope: "wizard"` tests and discards the draft. `scope: "list"` tests the applied card. Read `test_result`, `prompt_seen`, and `live_verified`. |
| `connect` | Requires `allow_activation: true`. List (default) and ordinary wizard connect confirm the activation flag, with `live_verified: false`. Use `scope: "wizard", verify: true` with `prompt_auth` to activate only after the test passes, with `live_verified: true`. |
| `disconnect` | Requires `allow_deactivate: true` and confirms the inactive status. |
| `active_warning` | `decision: "deactivate"` requires `allow_deactivate: true`. `decision: "cancel"` refuses before Configure because Studio may have suppressed the warning. Cleanup cancels an owned warning and checks the status. |

Use `without_client: false` for OCI with TNS or Easy Connect, and `true` for Direct with `host[:port]/ServiceName` or `host:port:SID`. Use nonconfidential literals. Readback gives presence or equality (`expect`) for address, login, title and comment.

The patch accepts `label_mode` (`auto` or `manual`), `title`, `comment`, `connection_string`, `login`, `login_prompt`, `without_client`, `system_tables`, `quote_names`, `clear_pool`, `single_session`, `busy_timeout`, and `connection_timeout`. Use `reset_title: true` to restore the Oracle title in manual mode. Timeout entries accept 0 to 2073600 seconds. Studio rounds fractional entries. `null` clears an editable field and it reopens as 0.

Changing `clear_pool` with a final single-session mode returns `NOT_APPLIED` for the entire edit. Busy timeout edits can survive a return to the pool. Direct → OCI preserves the applied connection timeout and reports `connection_timeout_discarded` for a dropped edit. Keep the site's login-prompt policy in force.

Tests cancel the prompt by default. `prompt: "wait"` observes timeout. Synthetic submission modes accept only the synthetic alias or Direct loopback on port 1.

For live tests use `prompt_auth: {action: "submit", login?, password_ref}`. Omit `login` to use the prompt's nonempty prefill. Use `{env: "LOGINOM_ORACLE_SECRET_…"}` or `{file: "relative/path"}` under `LOGINOM_ORACLE_SECRETS_DIR` (UTF-8, max 4096 bytes). Do not combine with `prompt` or `test_oci_before_apply`. Bad credentials produce `auth_failed` in test results.

With collapsed groups, use a flat list if a path or blank title edit returns `ORACLE_UPDATE_EXPOSURE_UNVERIFIED`.

## Scenario and common operations

Use `dock_connection_oracle_scenario` with `node_id`. Select the target node first.

- `read_inherited` checks the Oracle wizard and optionally compares `expect_address`. `update_inherited` applies a local `address` and verifies it after reopening. `reset_inherited` restores the configuration and verifies the required `expect_address`.
- `inspect_variables` counts available choices for `variable_field` in an inherited wizard and discards the draft. Password and login prompt are policy-protected. Use `bind_direct` with `variable_name` and `expect_direct` to verify the effective driver mode after reopening. Omit the variable name to return Direct to a literal.
- `link_consumer` connects `source_node_id` to the target node's connection input. Keep both ports visible. Require explicit permission before passing `replace_existing: true` for an occupied input.
- `inspect_consumer` reads `consumer_kind: "import" | "export" | "sql"`. Pass `source_node_id` for a linked Oracle source. Import views include `"sql"`, `"filter"`, `"activate_cancel"` (linked synthetic source) and `"activate_live"` (linked live source and `prompt_auth` required). Live import waits for tables and returns `consumer.live_verified: true` and a positive `tree_count`. The wizard closes without saving. Draft probes use `timeout_entry` (import), `batch_size` (export), or `consumer_variable` to count choices. Pass `variable_name` with `consumer_variable: "export_mode"` to check disabled modes.
- `update_consumer` applies `ignore_errors` to a linked `consumer_kind: "sql"` and verifies it after reopening. It does not execute SQL.
- For activation diagnostics use [the processes panel](processes-panel.md). Use `show_node` with a fresh process row to verify the selected node.

Use [connection management](connections-management.md) for inventory, labels, access, cloning and confirmed deletion. Use [connection selection](connections-selection.md) to preview and cancel deletion. Use `dock_connection_card(add_reference)` for a scenario reference and `dock_connection_ui(add_derived | repair_reference | inspect_scenario_connections)` for inheritance, rebinding and readback. Use [access modifiers](access-modifiers.md) for cross-package links. Use [variable port connections](variables-scenario-link.md) to connect the variable source before binding a field.

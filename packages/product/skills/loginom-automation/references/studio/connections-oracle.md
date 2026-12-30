# Oracle connections in Studio 7.4.2

Use a fresh `operation_id` and the prepared writable root scenario's `document_id` and `workflow_id`. Identify cards by GUID. Clear list filters before applying edits. Changes stay in memory. Use Save or Save As only on request, then reopen and verify by GUID.

## Card

Call `dock_connection_oracle` with `action` and `connection_id`. Omit `connection_id` for `create`.

| Action | Arguments and verification |
| --- | --- |
| `create` | Adds a blank card via the Oracle leaf under Databases. Returns the new GUID. Configure that GUID separately. |
| `read` | Use `inspect_tns: true` to count OCI aliases. From pooled mode, `inspect_busy_timeout: true` compares editability on opening, after returning to pool, and after reopening. |
| `update` | Applies `settings` and reopens for verification. Use `allow_empty_address: true` with explicit consent. `test_oci_before_apply: true` tests `SYNTHETIC_TNS` and applies the same draft only after an OCI client-load error. |
| `cancel` | Optionally edit `settings` in the wizard and discard them. Use `keep_then_discard: true` to verify that declining Close preserves the draft before discarding it. |
| `test` | Default `scope: "wizard"` tests a draft and discards it afterwards. `scope: "list"` tests an already applied card. Read `test_result`, `prompt_seen`, and `live_verified`. |
| `connect` | Requires `allow_activation: true`. Default `scope: "list"`; use `scope: "wizard"` for the wizard's Connect button. Status `on` confirms Studio activation and `live_verified` is false. |
| `disconnect` | Requires `allow_deactivate: true`. Confirms the inactive status of the target card. |
| `active_warning` | Use `decision: "deactivate"` and `allow_deactivate: true` for consent. `decision: "cancel"` refuses before Configure because Studio can remember suppression outside Dock. If cleanup encounters the owned warning, it uses Studio's Cancel and checks the active status. |

Use `without_client: false` for OCI with TNS or Easy Connect, and `true` for Direct with `host[:port]/ServiceName` or `host:port:SID`. Use nonconfidential literals and compare with `expect`. Readback gives presence or equality for address, login, title and comment. Enter real passwords in the native Studio prompt.

The patch accepts `label_mode` (`auto` or `manual`), `title`, `comment`, `connection_string`, `login`, `login_prompt`, `without_client`, `system_tables`, `quote_names`, `clear_pool`, `single_session`, `busy_timeout`, and `connection_timeout`. Use `reset_title: true` to restore the Oracle title in manual mode. Timeout entries accept 0 to 2073600 seconds. Studio rounds fractional entries. `null` clears an editable field and it reopens as 0.

Changing `clear_pool` with a final single-session mode returns `NOT_APPLIED` for the entire edit. Busy timeout edits can survive a return to the pool. Direct → OCI preserves the applied connection timeout and reports `connection_timeout_discarded` for a dropped edit. Keep the site's login-prompt policy in force.

A test cancels the login prompt by default. Use `prompt: "wait"` to observe the timeout. `submit_synthetic` and `submit_synthetic_enter` accept only the synthetic alias or Direct loopback on port 1. A classified refusal or cancellation can return `live_verified: false`.

With collapsed groups, `update` can return `ORACLE_UPDATE_EXPOSURE_UNVERIFIED` before applying if a changed path or a blank manual title could move the card and the list restoration cannot verify that move. Use a flat list for that edit.

## Scenario and common operations

Use `dock_connection_oracle_scenario` with `node_id`. Select the target node on the canvas first for wizard or context-menu operations.

- `read_inherited` checks the Oracle wizard and optionally compares `expect_address`. `update_inherited` applies a local `address` and verifies it after reopening. `reset_inherited` restores the configuration and verifies the required `expect_address`.
- `inspect_variables` counts available choices for `variable_field` in an inherited wizard and discards the draft. Password and login prompt are policy-protected. Use `bind_direct` with `variable_name` and `expect_direct` to verify the effective driver mode after reopening. Omit the variable name to return Direct to a literal.
- `link_consumer` connects `source_node_id` to the target node's connection input. Keep both ports visible. Require explicit permission before passing `replace_existing: true` for an occupied input.
- `inspect_consumer` reads `consumer_kind: "import" | "export" | "sql"`. Pass `source_node_id` for a linked Oracle source. Import views are `"sql"`, `"filter"` and `"activate_cancel"` (linked synthetic source). Inspect a literal draft with `timeout_entry` (import) or `batch_size` (export). Use `consumer_variable` to count choices, or `consumer_variable: "export_mode"` with `variable_name` to verify disabled radio buttons. Draft probes close the wizard without applying.
- `update_consumer` applies `ignore_errors` to a linked `consumer_kind: "sql"` and verifies it after reopening. It does not execute SQL.
- For activation diagnostics use [the processes panel](processes-panel.md). Use `show_node` with a fresh process row to verify the selected node.

Use [connection management](connections-management.md) for inventory, labels, access, cloning and confirmed deletion. Use [connection selection](connections-selection.md) to preview and cancel deletion. Use `dock_connection_card(add_reference)` for a scenario reference and `dock_connection_ui(add_derived | repair_reference | inspect_scenario_connections)` for inheritance, rebinding and readback. Use [access modifiers](access-modifiers.md) for cross-package links. Use [variable port connections](variables-scenario-link.md) to connect the variable source before binding a field.

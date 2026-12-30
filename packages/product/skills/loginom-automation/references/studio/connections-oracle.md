# Oracle connections in Studio 7.4.2

Use a fresh `operation_id` and the prepared writable root scenario's `document_id` and `workflow_id`. Use GUIDs to distinguish Oracle cards with the same label. Reveal filtered cards and collapsed groups before editing. The Oracle tools leave package changes in memory. Use Studio Save or Save As only on an explicit request, then reopen the package and read the card by GUID again.

## Card

Call `dock_connection_oracle` with `action` and `connection_id`. Omit `connection_id` for `create`.

| Action | Arguments and verification |
| --- | --- |
| `create` | Adds a blank card via the Oracle leaf under Databases. Returns the new GUID. Configure that GUID separately. |
| `read` | Opens and discards the inactive card's wizard. Optionally use `inspect_tns: true` in OCI to count the loaded TNS entries. |
| `update` | Apply a `settings` patch and reopen the same card to verify it. Use `allow_empty_address: true` only when the user explicitly accepts the empty-address warning. |
| `cancel` | Optionally edit `settings` in the wizard and discard them. Use `keep_then_discard: true` to verify that declining Close preserves the draft before discarding it. |
| `test` | Default `scope: "wizard"` tests a draft and discards it afterwards. `scope: "list"` tests an already applied card. Read `test_result`, `prompt_seen`, and `live_verified`. |
| `connect` | Requires `allow_activation: true`. Default `scope: "list"`; use `scope: "wizard"` for the wizard's Connect button. Status `on` confirms Studio activation and `live_verified` is false. |
| `disconnect` | Requires `allow_deactivate: true`. Confirms the inactive status of the target card. |
| `active_warning` | Use `decision: "cancel"` or `"deactivate"` with `allow_deactivate: true`. Studio can open Configure directly if its warning was suppressed previously. The cancel action uses the three-button warning's Cancel control. |

Use `without_client: false` for OCI with a TNS alias or Easy Connect string. Use `without_client: true` for Direct with `host[:port]/ServiceName` or `host:port:SID`. Put only nonconfidential literals in requests. Use `expect` to compare known values during readback. The receipt gives presence flags or equality results for address, login, title and comment. It gives the actual boolean and numeric flags. Keep passwords out of requests and use the native Studio prompt for real logins.

The patch accepts `label_mode` (`auto` or `manual`), `title`, `comment`, `connection_string`, `login`, `login_prompt`, `without_client`, `system_tables`, `quote_names`, `clear_pool`, `single_session`, `busy_timeout`, and `connection_timeout`. Use `reset_title: true` to restore the Oracle title in manual mode. For timeouts use integer seconds from 0 to 2073600 or `null` to clear an editable field. A cleared field reopens as 0.

A change to the applied `clear_pool` value requires the final mode to be pooled. If the final mode is single-session, an incompatible patch returns `NOT_APPLIED` for the entire edit. The busy timeout entered while editable can persist through a return to pooled mode. Switching from Direct to OCI discards a pending connection timeout edit and preserves the applied value. Look for `connection_timeout_discarded`. Keep the site's login-prompt policy in force.

A test cancels the login prompt by default. Use `prompt: "wait"` to observe the timeout. The modes `submit_synthetic` and `submit_synthetic_enter` are fixture-only and accept only the synthetic TNS alias or Direct loopback on test port 1. They enter synthetic values in the prompt. A classified refusal or cancellation can have a successful tool receipt with `live_verified: false`.

## Scenario and common operations

Use `dock_connection_oracle_scenario` with `node_id`. Select the target node on the canvas first for wizard or context-menu operations.

- `read_inherited` checks the Oracle wizard and optionally compares `expect_address`. `update_inherited` applies a local `address` and verifies it after reopening. `reset_inherited` restores the configuration and verifies the required `expect_address`.
- `inspect_variables` counts available choices for `variable_field` in an inherited wizard and discards the draft. Password and login prompt are policy-protected. Use `bind_direct` with `variable_name` and `expect_direct` to verify the effective driver mode after reopening. Omit the variable name to return Direct to a literal.
- `link_consumer` connects `source_node_id` to the target node's connection input. Keep both ports visible. Require explicit permission before passing `replace_existing: true` for an occupied input.
- `inspect_consumer` reads the import, export or SQL panel (`consumer_kind: "import" | "export" | "sql"`). Supply `source_node_id` for a connected Oracle edge or omit it to inspect a disconnected input. Import also supports `import_view: "sql"`, `"filter"` or `"activate_cancel"`. Use the latter on a linked synthetic source to cancel the login prompt and verify the empty table tree.

Use [connection management](connections-management.md) for inventory, labels, access, cloning and confirmed deletion. Use [connection selection](connections-selection.md) to preview and cancel deletion. Use `dock_connection_card(add_reference)` for a scenario reference and `dock_connection_ui(add_derived | repair_reference | inspect_scenario_connections)` for inheritance, rebinding and readback. Use [access modifiers](access-modifiers.md) for cross-package links. Use [variable port connections](variables-scenario-link.md) to connect the variable source before binding a field.

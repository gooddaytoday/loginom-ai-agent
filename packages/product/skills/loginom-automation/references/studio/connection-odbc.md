# ODBC connections in Studio 7.4.2

Prepare the root scenario in the module that owns the card. Supply its `document_id` and `workflow_id`, and a fresh `operation_id`. List the module first and use the exact `connection_id` for the ODBC card. Request write access for changes. These tools keep changes in the open package. Saving is a separate user request.

## Inspect

Use `dock_connection_odbc_read`:

- `list` returns the complete ODBC card inventory when the module list is loaded and unfiltered. It includes GUIDs, status and label mode. Clear filters if inventory cannot be confirmed.
- `read` opens an inactive card, waits for the settings to load and closes the wizard. `include_dsn_count: true` counts DSNs without returning their names. Zero is a valid result on Linux. An active card can be inspected with `list`.
- `read_access` returns the access modifier. `inspect_references` returns reference node and source GUIDs, orphan status and consumer count for the prepared scenario.

Labels can contain an entire connection string. The tools omit all card and reference labels, connection strings, logins, comments and native diagnostic text. The wizard reports whether a string or login is set and whether the password editor is available. The visible password mask gives no evidence that one is set. Use only non-confidential DSNs and driver attributes in tool arguments. Handle confidential parameters and credentials through the authorized Studio interface.

## Configure and test

Use `dock_connection_odbc`:

- `create` adds one ODBC card. Omit `connection_id`. Optional `settings` are applied and reread in the wizard. Adding the card is a separate Studio gesture. If the wizard declines the settings or its result is uncertain, inspect the list before trying Create again.
- `update` applies only the supplied settings and rereads the same card. `cancel` edits a draft, discards it and checks the original settings after reopening. These operations need explicit consent via `allow_deactivate: true` to configure an active card. The card stays inactive if Studio deactivates it.
- `connection_string` accepts a plain DSN or credential-free `DSN=` / `Driver=` attributes. Supported attributes include server, host, port, database, DBQ, encryption and trusted connection settings. Password and other credential attributes are refused. To apply an intentionally empty string, set `connection_string: ""` and `allow_empty_path: true` together. The second confirmation requires the specific Studio empty-path warning.
- Set `label_mode` to `auto` or `custom`. A `title` sets a custom label. An empty `comment` clears the comment. The wizard also supports `login`, `login_prompt`, `system_tables`, `quote_names`, `clear_pool`, `single_session`, `busy_timeout` and `connection_timeout`. Timeout values are whole seconds from 0 to 2073600. Apply pool changes separately before enabling one session if both must be retained. Respect disabled and hidden controls.
- `test` tests the existing settings of an inactive card. `scope` is `wizard` by default or `list` for the test that changes the list status. A completed test reports `test_passed` and, on refusal, a fixed category and a safe next step. If Studio asks for a password, the tool cancels the owned prompt. An authorized operator can sign in through Studio. Driver registration and driver library loading are independent checks.

## References and card management

Use `add_reference` with `connection_id` to add a reference to the prepared scenario. Use `replace_reference` with that target GUID and the existing ODBC reference `node_id` to change the source while preserving its lines. Inspect the result with `inspect_references`.

Use `rename` with `new_label`, `clone` with the source GUID, or `set_access` with `access_modifier`. Select the clone by its returned GUID even if the labels match.

Use `delete` with `confirm_delete: true` only after user authorization. Deletion requires an inactive card and provable dependency scope. Existing consumers, unverified submodels, additional modules or a public card block deletion. Move or remove consumers separately before retrying. If a browser action is uncertain, inspect its original `operation_id` and the prepared module before another gesture.

## Verification scope

On Studio 18500 the card and reference workflows and rejection handling can be checked with synthetic settings. A successful connection needs a configured DSN or functioning ODBC driver and a reachable authorized database. Package persistence and import, export and SQL execution belong to separate workflows.

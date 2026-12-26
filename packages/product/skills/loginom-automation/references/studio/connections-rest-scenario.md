# REST connections on a Studio scenario

Use `dock_connection_rest_scenario` on a prepared root scenario in Studio 7.4.2. Pass `operation_id`, `document_id`, `workflow_id`, and `action` on every call. Use a fresh operation ID for each new action. Inspect the same operation ID after an ambiguous return. Do not retry a mutation or save while it is uncertain.

## Observe and place

- `inspect_scenario` works in read-only packages. It returns current-module REST `connections`, canvas `references` and `derived_nodes`, and REST request `consumers`. Use the observed connection and node IDs. A sensitive card label can be null with `label_redacted: true`. A linked request may still have a visible line from an orphaned node.
- `add_derived` takes one REST `connection_id` or an exact unique card `label` in the current module. It adds a derived node with `Input_Var-0` and `Output_Connection-0`.
- `retarget_reference` takes a reference `node_id` and exactly one of `connection_id` or `clear_source: true`. It can restore an orphaned reference to a different REST card. Studio can require a second REST card in the current module to clear an existing binding. Check the returned binding and output port.

## Edit a derived node

Pass the derived `node_id`. `read_derived` reads the node. `update_derived` applies a patch and rereads the wizard. `cancel_derived` tries a patch, discards it and checks the original configuration. A missing base can return `REST_DERIVED_BASE_MISSING`.

- `settings` accepts `base_url`, `method`, `request_content_type`, `response_content_type`, `timeout_ms`, `skip_cert_verify`, `url_param_mode` (`query`, `segments`, `replace`), ordered `url_parameters` (rows with `name` and optional `type`), `extract_url_params` and `refresh_example`. Extraction requires replace mode. Set `accept_empty: true` if the analyst explicitly permits an empty URL.
- `variable_bindings` maps a field to `{ "mode": "variable", "variable": "<compatible name>" }` or `{ "mode": "direct" }`. Read `available_variables` for compatible names from a connected variable port. Supported fields are `base_url`, `method`, `url_param_mode`, `request_content_type`, `response_content_type`, `timeout_ms`, `skip_cert_verify`, `username`, `password`, `token`, `cert_path`, `key_path`, `key_password`. Supply a direct value only when that field is in direct mode or the same call switches it back to direct.
- `auth` uses the REST card modes in [connections-rest.md](connections-rest.md). Passwords, tokens and key passwords must be indirect references (`password_ref`, `token_ref`, `key_password_ref`). Use `{ "env": "LOGINOM_REST_SECRET_<NAME>" }` or `{ "file": "<relative path>" }` in `LOGINOM_REST_SECRETS_DIR`. The latter must be a regular UTF-8 file up to 4 KiB. Auth readback reports mode and presence flags.
- `restore_derived` resets the node to its base configuration. `update_derived_from_base` applies a pending base update or returns `REST_DERIVED_UPDATE_UNAVAILABLE`. Both require `node_id` and verify the consumer links.

## Link and delete

- `link_consumer` requires a free `Input_Connection-0` on `target_node_id` (REST request). Supply a REST reference or derived `source_node_id`, or a REST `connection_id` to place a reference first. One output can serve several requests.
- `replace_consumer_link` takes the same arguments for an occupied input, including a line from an orphaned REST source. Use `remove_old_reference: true` only if the displaced source is a reference with exactly one consumer. `unlink_consumer` takes only `target_node_id` and removes its REST connection line.
- `force_delete` requires `confirm_force_delete: true` and exactly one of `connection_id` or `connection_ids` (1–200 distinct GUIDs from the current module). Native deletion can leave references and derived nodes orphaned. `cleanup_orphans: true` removes references orphaned by this deletion and their incident lines. It preserves consumer nodes and derived nodes. Check `deleted_connection_ids`, `orphaned_references`, `orphaned_derived_nodes`, `removed_orphans` and `affected_consumers`.

Each successful receipt has `package_saved: false`. These actions do not contact REST services.

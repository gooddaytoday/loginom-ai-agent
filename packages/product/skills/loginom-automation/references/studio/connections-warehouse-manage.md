# Deductor Warehouse [Firebird] references and consumers

Use `dock_connection_warehouse_manage` in Loginom Studio 7.4.2 with a prepared root scenario. Pass a fresh `operation_id`, the prepared `document_id` and `workflow_id`, and one action. All successful results include `package_saved: false`.

| Action | Arguments and result |
| --- | --- |
| `inspect_references` | Read-only. Returns the DW Firebird references on the current scenario canvas with `node_id`, module `connection_id` when available, `orphaned`, `card_active`, and `consumer_node_ids`. An orphan may retain an old GUID and its outgoing links. Canvas labels are masked. |
| `replace_reference` | Writable. Pass the destination card's module GUID as `connection_id` and the DW Import or Export node ID as `target_node_id`. Rebinds only that node's connection input. An existing reference to the requested live card is a no-op. Returns the card and target IDs, `old_reference_node_id` (nullable) and `new_reference_node_id`. |
| `inspect_consumer` | Read-only. Pass `target_node_id` and optionally `consumer_kind: auto\|import\|export` (default `auto`). Returns the connection state, activation status, and currently available processes and dimensions. |
| `activate_consumer` | Writable. Uses the same node selector and optionally `prompt_auth` and `inspect_object`. Activates the linked connection if needed, waits for the metadata tree, then closes the wizard. |

DW Import opens the object step first. DW Export reaches it after the input-column step. `connection_state` is `none`, `configured`, or `error`. `activated` and `connect_enabled` describe the button and metadata state. Activation returns `already_activated: true` when the tree was already loaded. Each process and dimension has an `id` and `label` with sensitive text masked as `null`.

To inspect an import object's fields in an activation call, set `inspect_object` to an exact ID or unique label from the process or dimension list. The result includes `object_fields.saved` from the saved-field grid and `object_fields.source` from the source metadata tree if activation succeeded. The wizard returns to object selection before closing. These gestures do not apply the object selection or run the consumer.

## Password prompt

Provide only an indirect password reference. `prompt_auth.action` defaults to `submit` when a password reference is supplied. Optional `login` overrides the prefilled login.

```json
{"prompt_auth":{"password_ref":{"env":"LOGINOM_DW_SECRET_EXAMPLE"}}}
```

A file reference uses `{"file":"team/warehouse.txt"}` under the absolute directory set in `LOGINOM_DW_SECRETS_DIR`. The client reads a regular UTF-8 file of up to 4,096 bytes and removes one optional final newline. File traversal and symbolic links within the configured directory are rejected.

Use `{"prompt_auth":{"action":"cancel"}}` to dismiss the prompt explicitly. A confirmed cancellation returns `prompt_cancelled: true`, `activated: false`, and `connection_state: error`. A prompt with no `prompt_auth` is dismissed and returns `WAREHOUSE_PASSWORD_PROMPT_REQUIRED`. An unavailable secret fails before Studio interaction. An incorrect password or an incompatible character set can also produce `activated: false` and `connection_state: error`; that state alone does not determine the cause.

## Refusals and verification

- `WAREHOUSE_NOT_DW_CONSUMER` means the target wizard or explicit consumer kind does not match the request. `WAREHOUSE_CONSUMER_UNCONNECTED` means the connection cannot be activated from the wizard.
- `WAREHOUSE_INVALID_INPUT` means the selected input or its existing link could not be safely rebound. `WAREHOUSE_OBJECT_NOT_FOUND` means no matching visible object was available in the loaded tree.
- For `AMBIGUOUS` or `WAREHOUSE_MANAGE_UNCONFIRMED`, inspect the original `operation_id` and current canvas before retrying. A replacement can have created a reference or removed the old input link before a later step failed. Other consumers of the original reference keep their own links.

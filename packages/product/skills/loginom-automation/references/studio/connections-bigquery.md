# Studio · BigQuery

Use a prepared writable root scenario in Studio 7.4.2 and synthetic data in the user's own test storage. Pass the current `document_id`, `workflow_id` and a fresh `operation_id` on each operation.

## Catalog and card

- `dock_connection_ui(inspect_workbench)` inspects «Источники данных → Базы данных → BigQuery». Use `create_blank` with `provider_name: "BigQuery"` to insert one inactive card. Keep its `connection_id`. The catalog can contain both an original and a clone with the same automatic label.
- `dock_connection_bigquery(read)` reads the inactive card's wizard by GUID and closes it. `update` applies a `settings` patch in memory and verifies it by reopening the same card. `cancel` verifies that the applied values survived a discarded draft. Add `keep_then_discard: true` to verify «Нет» keeps the draft open before «Да» discards it. Cancelling first setup leaves the blank card.
- Use `dock_connection_manage` for `list`, `clone`, `rename`, `reset_label`, `read_access`, explicit `set_access`, and confirmed `delete` of an unreferenced card. Compare clone parameters through two reads by GUID. Use `dock_connection_selection(preview_delete_prompt)` to check and cancel the delete question. Stop if dependencies prevent deletion.

## Settings

| Argument | Wizard |
| --- | --- |
| `project` | `projectId` or `projectId:datasetId`. Studio applies its own validation. Check the automatic label after the project loses focus. |
| `label_mode`, `label`, `reset_label` | Choose `auto` or `manual`. Entering a label selects manual mode. For the provider name use `reset_label: true` in manual mode. |
| `comment` | Synthetic text, including line breaks. |
| `email`, `key_path` | Synthetic service account email and an existing test file path in Studio storage. Use a fixture without usable credentials. Email can be empty for JSON. |
| `system_trust`, `ca_path` | With trust off, apply a test CA or explicitly clear it with `""`. Read it back before enabling trust in a separate call. An omitted `ca_path` preserves the old value. If trust is already on, turn it off and apply before altering CA. `BIGQUERY_CA_SYSTEM_TRUST` refuses both a path and an empty reset while trust is on or being enabled, before changing the draft. |
| `google_drive`, `quote_names` | Drive and identifier quoting flags. |
| `clear_pool`, `single_session`, `busy_timeout` | Set pool cleanup while pooling is enabled. Set the wait in seconds in single-session mode (0–2073600). A blank wait is submitted as `null`; Studio can persist it as 0. |

A nonempty `key_path` or `ca_path` can be entered directly. To exercise «Открыть файл», set `file_picker` to the corresponding field and give the exact Studio path of a fixture listed in the dialog's current folder. PKCS #12 selection switches the filter. With `cancel` and `cancel_file_picker: true`, the picker is cancelled after confirming the row and path, and the original form value is checked. Readback reports only configured flags for the email, key path and CA path. It reads no file contents. A variable-bound field is identified by name in `bound_fields`; this operation edits literal fields only.

Studio validation errors use `BIGQUERY_STUDIO_*` codes with the original dialog text withheld. The tool closes the rejected draft and checks the applied state again. For `AMBIGUOUS`, inspect the original operation and prepared scenario before retrying.

## Connections, graph and persistence

- `test` and `connect` refuse before clicking Studio with `CONNECTION_EXTERNAL_TEST_BLOCKED` and `CONNECTION_EXTERNAL_ACTIVATION`. On an authorized isolated fixture, E041 is native Studio's missing Simba ODBC Driver for Google BigQuery 64-bit error. Wizard closure by itself supplies no activation proof. Use native diagnostics only in the authorized QA environment.
- Use `dock_connection_card(add_reference)` and `dock_connection_ui(add_derived)` to add scenario nodes. Read `inspect_scenario_connections` before and after a link change. Use `dock_scenario_link` for explicit port links and `dock_scenario_link_retarget` for explicit replacement. `repair_reference` rebinds a reference to a confirmed source and checks that its consumers remain attached. Use `dock_canvas_nodes_inspector` for a selected derived node and `dock_variables_mapping` to inspect its observed variable input mapping.
- For reader-only verification on Import, Export and SQL Script, inspect the actual consumer wizard in QA. Distinguish an inactive source from a missing source. Applying the connection card supplies no proof of consumer wizard behavior, query execution or access to Google Drive.
- Before a submodel move or an explicit access change, compare visibility with `read_access`. Studio can raise a private source to protected when composing a submodel. Expanding it does not restore private access.
- Only a separate, explicit package save writes the package. On an authorized test copy, open the package again and re-prepare the scenario before comparing persisted settings and links. Use the reopened document's identities.

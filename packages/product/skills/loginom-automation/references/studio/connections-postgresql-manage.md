# PostgreSQL references and card labels

Use `dock_connection_postgres_manage` in the prepared root scenario. Pass
`operation_id`, `document_id`, `workflow_id`, and an `action`. Use verified
card GUIDs and graph node IDs. This tool reports `package_saved: false` on
success. Changes live in the open package until a separate save.

- `inspect_references` works in read-only packages. It reports each PostgreSQL
  reference's node ID, canvas label, module card GUID, module label, card
  activity, and consumers. `output_port` reports `Output_Connection-0` for a
  live output or `Output_Undefined-0` for an orphaned output. When the card is
  missing, `orphaned` is true and the card GUID and module label are null.
  `unconnected_imports` lists database imports with a free `Input_Connection-0` port.
- `force_delete` requires `connection_id` and `confirm_force_delete: true`.
  It deletes a deletable PostgreSQL card even if it is in use. By default
  it leaves its scenario references and their edges in place as orphans.
  Set `cleanup_orphans: true` to remove those references and their edges
  while retaining their import nodes. The result lists orphaned or removed
  references and affected consumers in the current root scenario. The
  module card also becomes unavailable to references outside that scenario.
- `replace_reference` requires `target_node_id` and `connection_id`.
  The import must have one PostgreSQL reference on `Input_Connection-0`,
  including an orphaned reference. The old reference must be exclusive to
  the target import. The replacement card must exist in the current module
  and have a configured address. The action removes the old reference and
  connects the new reference's `Output_Connection-0` to the import input.
- `batch_reset_labels` takes `connection_ids` with 2–200 distinct PostgreSQL
  GUIDs. It selects those cards, checks the single-card toggle is disabled,
  and invokes Studio's bulk automatic-label command.

Use the zero-secret workflow. Supply IDs only, and keep passwords, credentials,
and private addresses out of arguments and logs. Sensitive labels are returned
as null and all labels are omitted from operation logs.

If an operation reports an uncertain effect, inspect its original
`operation_id` and the current graph before making another change. In particular,
a replacement interrupted after deletion can leave the import input free.

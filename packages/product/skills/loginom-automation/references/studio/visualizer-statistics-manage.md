# Statistics cards and report placements

Use `dock_visualizer_statistics_manage` from the prepared scenario. Include
`operation_id`, `document_id`, `workflow_id`, `node_id` and the exact tabular
`output_port`. For an existing card use its `view_guid`. This command returns to
the scenario by default. For matrix evidence before and after a card operation,
read the same identity with [Statistics](visualizer-statistics.md).

- `cards_list` returns card identities, kinds, ports, names, report GUIDs and the
  clipboard command state. Continue with `offset` from `details.next_offset`.
- `card_add` adds a new Statistics instance on the exact port, even if one exists.
  `card_clone` verifies a new GUID. Inspect both selectors on the new and old GUIDs
  to compare settings. Both use the same source records.
- `card_rename` accepts `name` and optional `decision: "cancel"`. Blank names are
  refused. `card_delete` and `card_delete_all` require `decision: "apply"` or
  `"cancel"`. Delete All applies to Statistics on the requested port. It uses
  Studio's node-wide Delete All when the requested set is the entire node
  inventory. Use `scope: "node"` explicitly to include every port and visualizer
  kind on that node. For linked cards require explicit `allow_linked_delete: true` because
  Studio deletes report placements with the source card. After a confirmed cascade,
  reopen the inventory to verify removal of those links and retention of neighbors.

## Clipboard

Use `card_copy` or `card_cut` with `view_guid` or a list of exact `view_guids`.
A mixed selection can include named Statistics and Table cards from several ports
of the same node. At least one Statistics card must belong to `output_port`.
`card_paste` accepts `target_node_id` and `target_output_port`. It admits the
clipboard captured by these commands in the same prepared session, chooses the
intended port and verifies the new cards. Recopy when the clipboard changes.
Compare Settings and matrix data after pasting onto a different schema.

In Studio 7.4.2, pasting a cut within the same node can show
«Не найден исходный модуль». `studio_refused` is returned only after this message,
empty clipboard arrays and unchanged cards are observed. A cross-node cut may
lose its buffer at navigation. Inspect the remaining cards and copy again only
on the user's instruction.

## Reports

Give the source `view_guid`. Use `group_path: []` for the root or a one-element path
for a top-level group. Use `report_add` with `create_group: true` to allow group
creation. `decision: "cancel"` with that mode requests cancellation of its prompt.
A duplicate is handled by Studio and the source GUID verifies the placement.
`report_show` navigates to the report inventory and verifies the source GUID in
the chosen group. Use `report_open` to read the matrix in the linked ReportsView.
Use `field_offset` and `max_fields` to read further pages. `report_id` identifies
the placement and `view_guid` identifies the original Statistics card.

For an explicit field change, use `report_configure` with `decision: "apply"`
and exact field Names in `select` or `deselect`. The operation checks write
access and the report binding before applying. It reopens the original field
selector and checks every flag. Confirm `source_fields_verified: true` in the
receipt. Both actions require an active tabular source in a writable package.
Set `return_to_scenario: false` to leave the linked ReportsView open.

`report_delete` requires an explicit decision. Success after apply confirms the
placement is gone, sibling reports are unchanged and `source_card_retained` is
true. `report_reload` requires `accept_source_reload: true` because it can
deactivate sibling reports. Check `neighbor_status_changes` for visible peers
in the same ReportsForm.

Do not close a package to clear the clipboard. Studio 7.4.2 can refuse package
close when a copy is pending (STAT-171). Persistence, reopening and discard are
separate QA actions on disposable copies. Card changes stay in memory.

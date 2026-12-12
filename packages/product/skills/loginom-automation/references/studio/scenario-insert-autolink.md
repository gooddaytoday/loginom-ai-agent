# Insert a node into a link or control autolinking

Use `dock_scenario_insert_autolink` on an editable prepared scenario. Observe
the current graph first. Pass the exact `document_id` and `workflow_id` from
`dock_prepare`, an `operation_id`, a catalog `node_type`, and a free
`position` in model coordinates. The drop snaps to the 8-unit grid. Keep the
chosen palette row visible and leave room for the new node.

## SCN-04 · Insert into a table link

Set `mode: "insert"`. Give the existing `link_guid`, or give
`source_node_id` and `target_node_id` for one unambiguous direct table link.
Optional `output_port` and `input_port` select zero-based table ports.
The new node must have a table input and output available on creation.
For example, use `transform.calculator` to insert «Калькулятор» between
«Сортировка» and «Фильтр строк».

Studio 7.4.2 requires separate canvas gestures for the splice. Dock drops N with Alt, verifies
A → N, removes the original A → B, then connects N → B. The final graph must
contain exactly the two new links and no direct A → B. Dock checks capacity
for one more node and one net additional link before the drop (200 and 400
respectively). Other direct links between the same endpoints prevent admission.

## SCN-27 · Add with or without a native autolink

Set `mode: "add"` and explicitly choose:

- `autolink: true` with `source_node_id`. Place the new node in the free
  area to the right of that source, within 192 model units of its origin,
  on the same row. Before dragging, Dock refuses positions where another
  source could win and reserves one link per potential compatible input
  subtype, using the output subtypes in horizontal reach as an upper bound.
  Choose a clearer position if the source cannot be established. Dock
  verifies exactly one new link from the declared source to the new node.
- `autolink: false`. Omit `source_node_id`. Dock holds Alt for the drop
  and verifies zero new links. The graph may already contain 400 links.

For example, add `transform.sorting` («Сортировка») to the right of an
Import node. Use the same free coordinates when testing the two modes in
separate drafts.

## Read the result and recover

`requested_state_verified: true` confirms the requested topology.
`node_ids`, `new_links`, `missing_link_guids` and `direct_link_present`
describe the observed changes. On `AMBIGUOUS`, inspect the original
`operation_id`, observe the same tab with `dock_workspace_observe`, then
call `dock_operation_recover` with `strategy: "accept_observed_state"`,
the fresh `observation_id`, and a new `recovery_operation_id`.
Recovery rechecks the graph and retries restoring the original zoom,
translation and scroll. If Studio has another window open, return to the
same prepared canvas before retrying recovery.

A recovered receipt with `requested_state_verified: false` acknowledges
the observed incomplete result. Review the surviving links before asking
for any repair. Treat an uncertain drop as a possible existing node and
keep the original operation ID. The operation and its recovery leave the
package unsaved.

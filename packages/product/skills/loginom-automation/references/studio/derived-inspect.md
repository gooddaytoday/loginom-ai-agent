# Inspect derived instances

Use `dock_derived_inspect` for the state and provenance of specific nodes on the active prepared Studio 7.4.2 scenario, including its current nested canvas. Read this snapshot before opening a wizard: Studio may synchronize an instance when opening its wizard.

- Use the `document_id` and `workflow_id` from the current successful `dock_prepare`. Supply 1–32 distinct exact canvas IDs in `node_ids`, in the order you want them returned. Take IDs from the active scenario observation. Keep case and braces. Captions and vendor IDs do not identify canvas nodes.
- Use a fresh `operation_id` for each new snapshot, including after any user action or after reopening and preparing the package. The tool leaves the selection, display settings and package untouched. It reads no history.
- `selected_node_ids` describes the current canvas selection of nodes. `derive_enabled` is the current availability of `btnDeriveModelNode`. Studio can still reject the command. `show_derived_nodes` is the active canvas toolbar toggle.

Each `nodes` entry reports:

- `node_id` is the graph identity. `global_node_id` comes from the instance data. `kind` comes from the native graph class, and `label` comes from the rendered label bound to that node. Duplicate visible captions can have different IDs or definitions.
- `vendor_id` identifies the observed derived definition through the instance's vendor. `vendor_modified` is the native instance flag. An explicit `false` means Studio reported the flag clear at this read. Compare instances individually after a base edit, a single update, or reopening. A snapshot cannot establish what changed earlier or how a file was stored.
- `status_visible` and `status_svg_visible` report the `Status` marker and its visible `status.svg`, separately from `vendor_modified`. `inheritance_info_visible` and `reference_info_visible` report distinct canvas markers.
- `canvas_base_node_id` identifies an in-canvas source when the native inheritance link and its endpoints identify it. `inheritance_line_visible` reports the individual drawing. A hidden drawing can coexist with a known definition or source. Ordinary wires and reference links are separate.

A `null` field means the observation could not be established. Visual fields require an owned, rendered canvas key. A visible ancestry line additionally requires its SVG to match a native inheritance edge with both endpoints bound to their graph cells. If Studio exposes duplicate keys, lacks a rendered label or has no verifiable edge for a line, report which observation is missing. Avoid inferring stale state from an icon or associating evidence by caption alone.

For a stale or ambiguous ID, reread the active canvas and retry with the exact IDs and a fresh operation ID. For an obstructed or changed canvas, let the user return to the intended prepared view before retrying. A refusal returns no partial snapshot.

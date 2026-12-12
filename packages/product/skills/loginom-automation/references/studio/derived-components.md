# Derived components in Studio 7.4.2

Use `dock_derived_component` in a prepared writable scenario. Supply a fresh
`operation_id`, the prepared `document_id` and `workflow_id`, and one
`change` object. Use local node `FGuid` values from the current workflow.
These operations edit the open package in memory. Package persistence is a
separate user decision.

## Create and configure · SCN-37

Pass `{kind:"create",node_id,allow_execute,allow_derived}` for a submodel.
Set at least one flag. `allow_execute` covers both Execute Node and Loop
(`chbAllowExecNode`). `allow_derived` permits derived nodes
(`chbAllowDerivedNode`). The operation applies the native
`ConfigureDerivedVendorForm`, reads both flags from the resulting vendor, and
returns its `vendor_id`. Studio supplies the label and visibility defaults.
Use the returned vendor for subsequent operations on this new component.

Loop, Execute Node and Reference Node receive a terminal refusal before any
gesture. Studio 7.4.2 can show an enabled command for those node types and
reject the action with `EBGException`. An existing referring component is
also refused to avoid creating an unintended duplicate.

## Place an instance · SCN-38

Pass `{kind:"instantiate",vendor_id,mode}` with the exact derived vendor
GUID. The component must be available in the active `pnlDerivedVendors`
tree and allow the requested kind.

| `mode` | Native gesture | Node |
| --- | --- | --- |
| `execute` | Drag | Execute Node |
| `loop` | Shift+drag | Loop |
| `derived` | Ctrl+drag | Derived submodel |

The adapter looks for a reachable vacant point on the visible canvas. The
resulting graph is limited to 200 nodes. The adapter verifies the one added
node, returns its `node_id` (local `FGuid`), and restores the palette and
canvas view used before the reveal.

## Update the derived configuration · SCN-39

Act from the parent scenario containing the derived instance. Edit the base
separately. Keep the instance's local `node_id` when invoking either command.

Pass `{kind:"update",node_id,locally_deleted_node_ids:[...]}` for
`mniUpdateConfiguration`. List the exact base child GUIDs deleted locally.
Use an empty list when no inherited children were deleted locally.

If the current graphs leave the origin of a difference unclear, Update
returns `NOT_APPLIED` before invoking the command. Confirm the relevant
history before using a fresh `operation_id` with the requested list.

- `DERIVED_BASE_DELETIONS_REQUIRED` asks for `base_deleted_node_ids` when
  the instance has children absent from the base. List the GUIDs of children
  deleted from the base that still exist in the instance. Use `[]` if all
  these children are local additions. Update checks that the listed children
  are removed and the other instance-only children are preserved.
- `DERIVED_LINK_DELETIONS_REQUIRED` asks for `locally_deleted_links` when
  the current base has a link absent from the instance between two surviving
  children. List the locally deleted links using native base GUIDs in
  `source_node_id`, `source_port_id`, `target_node_id` and `target_port_id`.
  Use `[]` if all such links are base additions. Update checks that the
  listed links remain absent.

Update checks current base nodes, labels and links in the resulting graph.

## Restore the original configuration · SCN-36, SCN-39

Pass `{kind:"reset",node_id,removed_nodes:[{node_id,previous_global_node_id}]}`
for `mniResetConfiguration`. Include `removed_nodes` if you recorded those
children's former `GlobalNodeID` values before deleting them. Reset restores
the base structure and discards local changes. Restored children retain the
inherited local GUID and have a distinct instance `GlobalNodeID`. The tool
returns their GUIDs and observed `GlobalNodeID` values. Both commands keep
the parent instance GUID.

Update and Reset run without a confirmation dialog in Studio 7.4.2. The
readback covers native graph structure and labels. Dedicated node tools are
needed to inspect processor-specific settings.

## Guard inherited sockets · SCN-36

Call `{kind:"delete_socket",direction:"input"|"output",node_id?,name?,rank?}`
on the prepared canvas. Pass the derived node's GUID as `node_id` on its
parent canvas. Inside the prepared derived submodel, omit `node_id`.
Use the native Name, DisplayName, or exact `rank`. Omit both selectors
when the direction has a single inherited socket. From the canvas, the tool
opens the target's ports wizard, reads its socket store, cancels the wizard,
and verifies the original canvas and graph. A wizard already open for the
target stays open. A unique match with `IsDerived: true` returns
`NOT_APPLIED / DERIVED_SOCKET_PROTECTED` with `effect_possible:false` and
`cleanup_complete:true`. A local, absent or ambiguous match returns
`DERIVED_SOCKET_NOT_PROVEN`. If return to the original canvas cannot be
confirmed, the result is `AMBIGUOUS` with `cleanup_complete:false`. The tool
uses only the wizard's Close path and leaves sockets and package contents intact.

## Recover an ambiguous result

1. Inspect the same `operation_id` with `dock_operation_inspect`.
2. Run `dock_workspace_observe` in the same document and tab.
3. Use `dock_operation_recover` with `strategy:"accept_observed_state"`, that
   observation ID and a fresh `recovery_operation_id`.

Recovery reads the original result, dismisses any owned temporary dialog
that can safely be cancelled, and restores the original view. For a completed
Update with a stable native graph that differs from the expected configuration,
recovery releases the pending operation and returns
`configuration_verified:false`. Inspect the actual graph before continuing.
Keep the original document and instance open. If the tab is busy, wait for
Studio to settle, observe the same tab again, and use a fresh recovery ID.
If the original instance cannot be re-observed, stop and ask the user to
inspect the open package. Recovery never repeats Update or saves the package.

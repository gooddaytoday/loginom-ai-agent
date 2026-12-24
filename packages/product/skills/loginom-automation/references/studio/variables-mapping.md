# Studio variables and port mappings

Use `dock_variables_mapping` in the active writable Studio workflow. Each call
takes a fresh `operation_id`, the `document_id` and `workflow_id` returned by
`dock_prepare`, and the target `node_id` from `dock_workspace_observe`.
Use the current graph observation after navigation. The operations apply wizard
settings in the current package session. Save and Save As are separate operations.

| Scope | Arguments beyond the IDs |
| --- | --- |
| Local variables in a root module | `kind: "scenario"`, `change: "upsert"`, `name`, `type`, `value` |
| Local variables inside a prepared submodel (VAR-17) | `kind: "submodel"`, `change: "upsert"`, `name`, `type`, `value` |
| Delete one local variable | `kind: "scenario"` or `"submodel"`, `change: "remove"`, `name` |
| Rename one local variable | `kind: "scenario"` or `"submodel"`, `change: "rename"`, `name`, `new_name` |
| Reveal a hidden control port (VAR-13) | `kind: "control"`, `change: "show"` |
| Hide a disconnected control port | `kind: "control"`, `change: "hide"` |
| Set a control default (VAR-13) | `kind: "control"`, `change: "default"`, `name`, `type`, `value` |
| Add one output row (VAR-19) | `kind: "mapping"`, `change: "add"`, `port`, `name`, `type`, `value` |
| Remove one output row (VAR-19) | `kind: "mapping"`, `change: "remove"`, `port`, `name` |
| Link a source to one existing output row (VAR-19) | `kind: "mapping"`, `change: "link"`, `port`, target `name`, input `source` |
| Clear every link in the port wizard (VAR-19) | `kind: "mapping"`, `change: "clear_links"`, `port` |

See [inspection, search, synchronization, input and derived output mapping](variables-mapping-workflows.md).
Use the [variable link operation](variables-scenario-link.md) for connections between nodes.

For `kind: "scenario"`, prepare the root module and target its built-in
«Переменные сценария». Both local scopes edit only port 4. A rename keeps
the type, value and custom label. A label equal to the old Name follows the
new Name. The new Name must be free, ignoring case.

For VAR-17, use `dock_prepare` with `graph_navigation.direction: "enter"` and
the observed submodel node reference. Observe the child graph and target its
«Переменные сценария» builtin. The operation edits its `Output_Var-4`
(«Переменные пользователя»). The parent has a separate variable set.
Use technical Names matching `^[A-Za-z_][A-Za-z0-9_]{0,127}$`. Name matching
is case-insensitive, and editing keeps the original spelling. Use an explicit
`null` for NULL. The type can be `boolean`, `datetime`, `real`, `integer`,
`string`, or `variant`. For a non-NULL Variant use a typed scalar object such
as `{"type":"real","value":1.5}`. Studio can coerce integral Variant reals to
integers. Use a decimal string for an Int64 outside JavaScript's safe integer
range and local ISO date-time text with no time zone. Verification requires
the editor to preserve the requested value.

For VAR-13, target the node that owns `Input_ControlVar`. If needed, reveal
it first with `show`. Use `default` for an existing unlinked variable and
supply its current type. A linked variable or locked type/value editor
produces a refusal before any value is written.
For control input operations and adding rows, see [Control input mappings](variables-mapping-controls.md).
Use `hide` on a disconnected control port. To verify a retained default after
showing it again, issue `default` with that exact type and value and check
`changed: false`.

For VAR-19, pass the native index from the observed `Input_Var-N` drawing, or
`"control"` for a visible `Input_ControlVar`. The output rows are the right
side of `TuneVariablesMappingWizard` for this input port. When Studio hides
«Связи» (`rbLinks`) on a port without a source, `add`, `remove`, and the
control `default` still use the right-side grid. `link` and `clear_links`
return `NOT_APPLIED` after closing the wizard. On removal, verify the returned
`autosync: false`.

Linking uses «Связи». Use `link` directly to reassign an occupied source or
target. In one wizard opening, Dock clears the links, restores unrelated
links and sets the requested link. Dock checks the draft before Done and
verifies the resulting links and previously unlinked neighboring values
after reopening. `clear_links` uses «Удалить все связи» (`btnTargetClearLinks`),
confirms Studio's clear-links prompt if shown, and refuses an unavailable or
disabled control. After `clear_links`, check `requested_state_reached`.
Studio can reattach same-name variables when the wizard reopens. In that case the result shows
`auto_relinked: true`, `requested_state_reached: false`, and the actual
`link_count` with up to 12 observed links.

If Studio requests node deactivation before opening the port, the operation
declines and returns to the graph. Use an inactive node before trying again.
On `AMBIGUOUS`, call `dock_operation_inspect` with the original
`operation_id`. If it offers `accept_observed_state`, observe the same
workflow with `dock_workspace_observe`, then call `dock_operation_recover`
with that strategy, the original `operation_id`, the fresh `observation_id`,
and a new `recovery_operation_id`. Dock rereads the original port and clears
the pending operation when it confirms the result. For `clear_links`, if
Done was confirmed before readback was interrupted, recovery reports any
auto-relinked variables without pressing Done again. Wait for confirmation
before attempting another change.

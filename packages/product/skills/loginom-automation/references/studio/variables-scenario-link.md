# Connect and disconnect variable ports

Use `dock_variables_scenario_link` with a fresh `operation_id`, the prepared
`document_id`, `workflow_id`, `change`, and the exact port GUIDs from a fresh
`dock_workspace_observe` graph. Match the edge to its nodes and native port
indexes, then take the GUIDs from their `variable_outputs` and
`variable_inputs` entries. The target may be a regular variable input or the
visible control input. Scenario outputs 0, 3 and 4 are supported.

| `change` | Requested orientation and guard |
| --- | --- |
| `connect` | Pass the variable `source_port_guid` and a free `target_port_guid`. |
| `replace` | Pass the new `source_port_guid`, the occupied `target_port_guid`, and the observed `previous_source_port_guid`. Studio replaces the edge in one drag and keeps the input GUID. |
| `remove` | Pass the existing `source_port_guid` and `target_port_guid`. Dock selects their exact edge and confirms «Удалить выделенную связь?». |
| `cancel_remove` | Pass the endpoints as for `remove`. Dock answers «Нет» and verifies the unchanged edge. |

If a prior receipt supplied the current `link_guid`, pass it as an additional
guard for an occupied input. The verified response returns the affected
`link_guid` and, for replacement, `previous_link_guid`. Other consumers must
keep their edges. The operation changes only the prepared package in memory.
After manipulating a control edge, inspect its variable mappings with
`dock_variables_mapping` to verify the effective rows and defaults as needed.

Both addressed ports and the selected line must be reachable on the current
canvas. After `AMBIGUOUS`, inspect the original `operation_id` before any
further edit.

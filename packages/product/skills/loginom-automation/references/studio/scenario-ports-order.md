# Studio scenario ports and execution order

Use `dock_scenario_ports_order` in the active editable scenario for SCN-30 and SCN-31. Use the `document_id` and `workflow_id` from `dock_prepare`, exact node IDs from `dock_workspace_observe`, and a fresh `operation_id` for each requested change.

| Mode | Additional arguments | Verified result |
| --- | --- | --- |
| `set_port_label` | `node_id`, observed port TID suffix in `port` (e.g. `Input_Data-0` or `Output_Data-0`), `label` | The exact port's `FDisplayName` matches the requested text. |
| `set_output_counts` | `enabled` | `btnSocketItemCountToggle` matches the requested state. Active table and variable outputs can display counts. |
| `set_order_ports` | `enabled` | `btnExecutionOrder` matches the requested state. Connected execution-order ports stay visible when the mode is off. |
| `add_order_link` | `source_node_id`, `target_node_id` | There is one new link from the source `Output_Order` to the target `Input_Order`. |
| `remove_order_link` | `source_node_id`, `target_node_id` | The exact directed order link is absent. If the mode is off, each endpoint with no remaining order links is hidden. |

For a port label, copy the exact suffix from the port's observed TID. Use `mniEditPortDisplayName` through the tool to edit that port's display label. For counts, use the requested boolean. Studio renders `;PortLabel;Label` on active eligible outputs. No count is expected on a connection port or before eligible outputs are active.

To add a dependency, enable the order ports, then pass the node that must finish first as the source. The tool refuses self-links, cycles (including those through existing data links), occupied or incompatible order ports, duplicates, and insertion into a 400-link graph before the drop. When removing a dependency, use the original source and target direction. Linking uses native port identities during SVG redraws. The operation restores the original diagram zoom and scroll after revealing ports.

A matching label or toggle is a verified no-op. On `NOT_APPLIED` with `effect_possible:false`, read the refusal and use a new ID for a corrected request. On `AMBIGUOUS`, inspect the original `operation_id` with `dock_operation_inspect`. If it offers `accept_observed_state`, observe the same scenario with `dock_workspace_observe`, then call `dock_operation_recover` with the original ID, the new `observation_id`, and a fresh `recovery_operation_id`. Recovery verifies the requested state and the original workflow without replaying the edit. Once the effect is confirmed, recovery restores and verifies the original zoom and scroll if needed. Keep the scenario open until the original receipt is settled. These operations never invoke Save or Save As.

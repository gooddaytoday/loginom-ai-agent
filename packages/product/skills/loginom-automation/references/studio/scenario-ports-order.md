# Studio scenario ports and execution order

Use `dock_scenario_ports_order` in the active editable scenario for SCN-30 and SCN-31. Use the `document_id` and `workflow_id` from `dock_prepare`, exact node IDs from `dock_workspace_observe`, and a fresh `operation_id` for each requested change.

| Mode | Additional arguments | Verified result |
| --- | --- | --- |
| `set_port_label` | `node_id`, observed port TID suffix in `port` (e.g. `Input_Data-0` or `Output_Data-0`), `label` | The exact port's `FDisplayName` matches the requested text. |
| `set_output_counts` | `enabled` | Studio's toggle and stored preference match. When enabled, `output.counters` lists the verified numeric canvas labels with `node_id`, `tid`, and `count`. When disabled, the labels are hidden and the list is empty. |
| `set_order_ports` | `enabled` | `btnExecutionOrder` matches the requested state. Connected execution-order ports stay visible when the mode is off. |
| `add_order_link` | `source_node_id`, `target_node_id` | There is one new link from the source `Output_Order` to the target `Input_Order`. |
| `remove_order_link` | `source_node_id`, `target_node_id` | The exact directed order link is absent. If the mode is off, each endpoint with no remaining order links is hidden. |

For a port label, copy the exact suffix from the port's observed TID. Use `mniEditPortDisplayName` through the tool to edit that port's display label.

To verify a row counter, execute a node with a table output and verify the completed port's `row_count` with `sample_rows:0`. Return to the scenario with that output active and visible. Enable counts and match the node and output port in `output.counters`, then compare its numeric `count` with `row_count`. A count of zero verifies an empty active output. Studio also counts variables on active variable outputs. Inactive outputs and connection-order ports have no counter. The tool verifies numeric text on the canvas. When a label edit removes the counter's TID, the tool uses the native count cell and the previously verified port TID. Disabling counts also verifies that native count text is hidden.

To add a dependency, enable the order ports, then pass the node that must finish first as the source. The tool refuses self-links, cycles (including those through existing data links), occupied or incompatible order ports, duplicates, and insertion into a 400-link graph before the drop. When removing a dependency, use the original source and target direction. Linking uses native port identities during SVG redraws. The operation restores the original diagram zoom and scroll after revealing ports.

A matching label or a toggle with verified canvas state is a no-op. On `NOT_APPLIED` with `effect_possible:false`, read the refusal and use a new ID for a corrected request. On `AMBIGUOUS`, inspect the original `operation_id` with `dock_operation_inspect`. If it offers `accept_observed_state`, observe the same scenario with `dock_workspace_observe`, then call `dock_operation_recover` with the original ID, the new `observation_id`, and a fresh `recovery_operation_id`. Recovery verifies the requested state and the original workflow without replaying the edit. Once the effect is confirmed, recovery restores and verifies the original zoom and scroll if needed. Keep the scenario open until the original receipt is settled. An empty observation page can omit the graph (check `page.scope`, `page.next_cursor`, and `ui.truncated.nodes`). Leave the owned draft open for CLI shutdown to discard and close. These operations never invoke Save or Save As.

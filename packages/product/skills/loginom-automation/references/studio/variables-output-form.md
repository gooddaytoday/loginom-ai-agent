# Derived variable output Add form

Use `dock_variables_output_form` for VARS-120 in a prepared writable Studio 7.4.2 scenario. Supply a fresh `operation_id`, the prepared `document_id` and `workflow_id`, and the exact `node_id`, native `Output_Var` index as `port`, and `port_guid` from the observed graph. Pass the exact technical `name` of an existing definition to select.

The node must be inactive and unlocked. The tool opens the derived-output wizard, selects the requested row and reports whether Edit, Clone, Move Up and Move Down are enabled for that row. It opens Add once and reads the initial name, display name, data type, usage type and description. In VARS-120, the observed default codes were 5 for data type and 0 for usage type, with `value_present: false` and `null_present: false`.

The `SUCCEEDED` receipt already confirms `definitions_unchanged: true`, `returned_to_graph: true`, and `package_saved: false`. Use the receipt to report the result. The tool confirms Cancel and compares the complete target grid (up to 128 rows) before returning this receipt. After `SUCCEEDED`, do not reopen the wizard through `dock_variables_mapping` to verify unchanged definitions.

Use `dock_variables_mapping` with `kind: "derived_output"` and `change: "inspect"` only before this operation if the exact row name is unknown, or for a separately requested mapping task.

The tool declines an owned deactivation prompt and uses the wizard's Close command. It never uses Apply, Done, Save or Save As.

If cleanup is unconfirmed, use `dock_operation_inspect` for the original `operation_id`, observe the original graph with `dock_workspace_observe`, then use `dock_operation_recover` with `accept_observed_state` and that observation. Recovery reads the same session and target, checks that the original wizard closed and its observed server cancellation completed, and requires proof that definitions matched before Close. A completed inspection can then return its original form data. If the form could not be read, verified cleanup can settle the original `NOT_APPLIED` result. Keep the operation pending when any proof is missing. Do not reopen the wizard or repeat Cancel or Close.

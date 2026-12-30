# Derived variable output Add form

Use `dock_variables_output_form` for VARS-120 in a prepared writable Studio 7.4.2 scenario. Supply a fresh `operation_id`, the prepared `document_id` and `workflow_id`, and the exact `node_id`, native `Output_Var` index as `port`, and `port_guid` from the observed graph. Pass the exact technical `name` of an existing definition to select. Use `dock_variables_mapping` with `kind: "derived_output"` and `change: "inspect"` to confirm an existing definition when needed.

The node must be inactive and unlocked. The tool opens the derived-output wizard, selects the requested row and reports whether Edit, Clone, Move Up and Move Down are enabled for that row. It opens Add once and reads the initial name, display name, data type, usage type and description. In VARS-120, the observed default codes were 5 for data type and 0 for usage type, with `value_present: false` and `null_present: false`.

Success confirms Cancel, unchanged definitions in the complete target grid (up to 128 rows), and return to the original graph. The tool declines an owned deactivation prompt and uses the wizard's Close command. It never uses Apply, Done, Save or Save As. On an uncertain result, inspect the original `operation_id` and confirm the scenario is back on its original graph before proceeding.

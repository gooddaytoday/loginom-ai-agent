Use the existing “Переменные сценария” builtin in the root scenario. Observe the prepared graph. Build target.ref from its nodes[].node_id plus document_id and workflow_id issued by dock_prepare (the UI node_ref with a caption is a different legacy reference); never guess a GUID or create a new builtin. Only user output 4 is writable. Do not set target.label/position, add links, mappings, or use Execute.

<!-- mode: values -->
Apply: type `variables.user`, mode `values`, target.kind `existing`, inputs `[]`, mappings `[]`, finish `done`, read.ports `[]`. Parameters:

```json
{"variables":[{"name":"limit","type":"integer","value":3},{"name":"skip","type":"integer","value":2}]}
```

A patch addresses case-insensitive ASCII names. Existing types, labels and unmentioned variables are preserved. New labels equal names. Types: safe integer, finite binary64 real, boolean, string, civil datetime; explicit JSON null is NULL, distinct from zero, false and empty string. No conversion of an existing type. Finish close cancels the draft. Done commits the values without execution or package Save; configuration.readback is independently reopened and checked.

For a read-only port 4 request, use dock_node_read. Use a NEW operation_id and source_operation_id from a successful values operation or snapshot in this preparation with confirmed cleanup:

```json
{"operation_id":"read-user-1","source_operation_id":"values-1","read":{"ports":[],"variable_ports":[4]}}
```

Wait on that same operation. Read output.variable_ports[0]: complete typed variables with cell.is_null/value, count and completeness. Match rows by case-insensitive Name across reads. Studio can renumber IDs on reopen. Integer cell.value is an exact decimal string. Builtin source is snapshot, native_source VariablesEditValuesWizard, execution_id null and a new read_id. It opens only for reading and closes by Cancel. A snapshot also works in a dirty package and reports its modification state. When the user requests Save, use package.save_checkpoint in the same prepared workflow, then take a snapshot before package.save_as or reopening.

To delete variables send `parameters:{"variables":[],"remove":["name"]}` (case-insensitive existing names; `variables` may be omitted). `remove` cannot overlap `variables`; an unknown name refuses before any edit. Other labels, types, values and relative order are kept; readback `removed` and `variables` show the final set. Calls without `remove` behave as before.

For updates send only the changed names, e.g. limit=5 and skip=10, finish done. Take the fresh snapshot above when verifying saved values. Verify every retained name, type and untouched value in output.variable_ports[0], and keep its read_id as final evidence. configuration.readback confirms the edit. Do not claim an execution ID, table result or persisted contents from Done alone. Cold verification reopens the saved package and takes the same clean snapshot. Executable variable nodes retain their separate Execute/VariablesForm read contract.

For scenario values (including a numeric threshold or report date), choose variables.user / values and parameters.variables, using the existing builtin. Use type real with a JSON number, e.g. 0.15 (decimal point; never a comma/string). Use type datetime with civil ISO YYYY-MM-DDTHH:mm:ss, optional .000, e.g. 2026-10-31T00:00:00. No timezone conversion. Nonzero input milliseconds, timezone suffixes, date-only/invalid dates and empty real/datetime refuse before UI. Explicit null creates a typed NULL; it never means current time or zero. Stored datetime reads retain milliseconds, real reads preserve binary64. For calculations depending on these variables use the existing table Calculator Var.name and its variable input, then filter computed flags; the Filter variable operand itself supports only integer/string. Patch only threshold/report_date to change those values; preserve consumers, all other values and labels.

If the current preparation has no successful source operation for port 4, obtain one with dock_node_apply on its existing ref. Use variables.user / values, parameters {"variables":[]}, inputs [], mappings [], finish close, read.ports []. Then use its successful operation_id as source_operation_id for dock_node_read. Follow pending/recovery when effects or cleanup remain unconfirmed.

After closing/reopening a package (including package.save_as), obtain a fresh preparation with dock_prepare, intent open_package, package_path and a NEW operation_id. Observe its graph and use its NEW document_id/workflow_ref and current node refs. A source_operation_id remains bound to its original prepared workflow, even when the saved node GUID is unchanged. Reexecute saved consumers with their freshly observed refs and preserved parameters.
<!-- /mode -->

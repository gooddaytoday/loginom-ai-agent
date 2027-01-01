# Studio Operations: Variables

Operations for package variables, scenario variables, port variable mappings, links, and copying.

| Area | Reference |
| --- | --- |
| Package variables | [Create, update or delete a variable on the package Variables page](variables.md) |
| Package variable commands | [Read definitions, change properties and verify deletion scope](variables-package-commands.md) |
| Scenario variables | [Read named variables in ports 0, 3 and 4](scenario-variables.md) |
| Submodel and port variables | [Edit local variables, control defaults, and port mappings](variables-mapping.md) |
| Derived variable output form | [Inspect the Add form and cancel without applying](variables-output-form.md) |
| Variable mapping controls | [Inspect and synchronize variable/control inputs](variables-mapping-controls.md) |
| Variable mapping workflows | [Batch mapping workflows and verification](variables-mapping-workflows.md) |
| Variable port connections | [Connect, replace or remove variable links](variables-scenario-link.md) |
| Port variables copy | [Copy variables with a conflict policy in isolated CLI](variables-copy.md) |
| Package variable order | [Move a group or check the Variables grid](#package-variable-order) |

## Package variable order

Use `dock_package_variable_order` in a prepared writable Studio 7.4.2 scenario. Supply its `document_id` and `workflow_id` plus a fresh `operation_id` for each request. The grid must start in ascending Index order with its search empty. The tool returns name–Index pairs and selection evidence, with values omitted. It verifies at most 128 rows subject to the full receipt size limit.

Examples below show the mode-specific arguments. Use exact technical names from the package and a substring of the display label for the search.

- For VARS-43, call `{"mode":"move","names":["Limit","Offset"],"direction":"up","restore":true}`. Studio moves the group once, verifies the full inventory and order, and uses the opposite command to restore the initial order. At an Index boundary, `boundary:true` confirms no move. Omit `restore` to retain the change in memory.
- For VARS-02, call `{"mode":"move","names":["Limit","Offset","Factor","Start","End"],"direction":"down"}`. Choose five rows with room to move. `reopened` must match `after` and `reopened_selection` must be empty after switching to the scenario and back.
- For VARS-42, call `{"mode":"selection","names":["Limit","End"],"filter":"Quantity"}`. Choose non-adjacent rows so the label search hides exactly one. Compare `filtered_selection` with `visible_selection`. The tool clears its search and verifies deselection on reentry.
- For VARS-44, call `{"mode":"sort"}`. Read `after` in the reported `sort_direction`, check the original name–Index pairs, and confirm the six `sortable_columns`. The tool restores the original Index view and returns to the scenario.

No mode invokes Save or Save As. On an ambiguous result, inspect that operation and the original package before making another change.

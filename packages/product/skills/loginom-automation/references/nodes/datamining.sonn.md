# Самоорганизующаяся сеть · datamining.sonn

Use `dock_action_describe` for `datamining.sonn` and `dock_node_apply` for the
1D Kohonen network. The supported normalization is `none`. Connect one
calculated tabular source to input 0. Select continuous numeric features by
their exact input field names. Identifiers such as RowID remain input columns,
outside the feature set. Constant selected features are rejected by the
handler before target preparation. Correct missing or invalid values at the
source.

SONN requires the verified native icon class `bg-vendor-icon-sonn` (palette
`Data_Mining > Самоорганизующаяся сеть`). An existing node with an
unrecognized type is refused before graph edits.

<!-- mode: kohonen -->
## Train or retrain

Use `mode:"kohonen"`, `finish:"execute"`, and
`read:{ports:[0,1],sample_rows:100,require_exact_numbers:true}`.
For creation supply `features:[{kind:"input_field",name:"X"}, …]`, `size_x`
from 2 to 100 and an integer `seed` from 1 to 2147483647, inclusive.
This range applies to explicit seeds in public training requests. Use `normalization:"none"`
to set the normalizers explicitly. Leave mappings empty to retain the native
output schemas. For retraining use the same existing node and pass the
selected features again for preflight. Omit an unchanged X size or seed.
Execute the current source first so its exact values can be checked.

<!-- /mode -->

<!-- mode: apply -->
## Apply the saved weights

Update the same import to the holdout while retaining its links and schema. Execute the import before Apply.
Use the same existing SONN reference, `mode:"apply"`, `parameters:{}`,
`inputs:[]`, `mappings:[]`, and `finish:"execute"`. Inspect the saved
configuration and execute it without Teach or saving the wizard. An
untrained or invalidated model requires a separate explicit training request.
Proceed to replacement training only on an explicit request.

<!-- /mode -->

## Read the two outputs

Port 0 has Cluster, Node, Distance and the original input fields. Port 1 has
Node, Cluster and the selected feature weights. Read both from the same
verified execution. A bounded sample can be incomplete. Compare full
coordinate tables to verify that Apply preserved weights and that
replacement training refreshed them. Use `dock_node_read` with the completed
local operation and fresh read ID when the current active output needs to be
read again.

Use `dock_node_wait` for a pending operation. Save the verified package only
when requested.

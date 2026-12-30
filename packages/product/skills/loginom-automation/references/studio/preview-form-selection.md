# Studio Quick Preview form selection

Use `dock_preview_form_selection` (PREV-66) with the prepared Studio 7.4.2
document and workflow. Open Quick Preview and switch to the record form first.

- Set `action: "select"` and supply the exact technical `key_name`.
  `target: "row"` clicks the form key number and selects the whole key row.
  `target: "cell"` clicks that key's value cell. The target must be visible.
- For a separate, explicitly requested Ctrl+Down check, leave the selection and
  focus in the form grid and call `action: "probe_ctrl_down"` with the same
  `key_name` and `target` and a new `operation_id`.
  The tool verifies a single matching selection and grid focus before sending
  the shortcut once. Read `key_order_unchanged` for the observed result.

`selection.type` is `rows` or `cells`. Read `selection.rows` for the technical
name of the selected key row or `selection.cells` for the selected value cell.
For the Ctrl+Down check, this is the selection verified immediately before the
shortcut. In Studio 7.4.2 observations, Ctrl+Down preserved the key order.
The operation sends no data-editing or package-saving commands.

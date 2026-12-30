# Caching in Parameters of Fields

Use these operations on the active Studio 7.4.2 scenario with one selected, inactive **Параметры полей** node, connected to a ready input schema in a writable package. Pass `operation_id`, `document_id`, `workflow_id` and `node_id` from the prepared workspace and the observed graph. Use a fresh operation ID for each new request.

- `dock_caching_fields_read` opens the owned wizard, reads the manual mode and field records, and closes it. Optional `fields` opens and cancels the group editor, returning its initial `value`, `text` and `disabled`. A mixed selection in mode 3 returns `null` and empty text. Method 0 returns `0` and «Отключено».
- `dock_caching_fields_edit` takes 1–8 ordered `steps` in one wizard draft. A step is `{"mode":3}` or `{"fields":["group","amount"],"method":2,"editor":"apply"}`. Use exact technical names or `"fields":"all"` for the whole ready grid. The grid inventory is bounded to 200 rows.
- A field step with `"editor":"cancel"` selects the requested value and cancels only the field editor. An edit with `"finish":"cancel"` discards the entire wizard draft. Use `"finish":"apply"` to apply the draft in memory and read it again from a new wizard. Both finishes return to the original graph and report `wizard_count:0` and `package_saved:false`.

General modes are `0` («Отключено»), `1` («При активации»), `2` («При обращении») and `3` («Выбранные поля»). Modes 0–2 lock the field editor. Mode 3 allows field methods 0–2. Each character of `cell_editable` records one observed cell by position. `1` means editable, `0` means locked, and `?` means the cell was outside the rendered grid.

Read `current.mode` and `current.field_names` for the observed mode and full field order. The same index in `current.methods`, `current.required`, `current.usage_type` (Studio `UsageType`), `current.is_derived` and `current.cell_editable` describes that field. In edit receipts, `current` comes from reopening the wizard. Start with `before.mode` and `before.methods`, then read `steps[].draft.mode` and `steps[].draft.methods` after each step. A draft returning `methods_unchanged:true` confirmed the whole previous method array, starting from `before.methods` for the first step. All method arrays use the same full field order. `steps[].editor` reports the initial editor observation for the selection.

With a clean three-field source in mode 3, `[1,2,0]` makes idx and group required with usage 3. After setting idx to 0, idx returns to usage 0 and becomes optional if its caching method was its only edit. Compare other existing field edits separately.

`CACHING_FIELDS_RESPONSE_BUDGET` means the complete report could not be delivered within the reply limit. The wizard was closed and no edit was applied. A shorter sequence can reduce the edit report. For a schema whose field names alone exceed the budget, inspect or configure the fields directly in Studio.

## Verification examples

- CACHE-07–09 and CACHE-18. Inspect one field under each general mode. Check disabled cells and editor. Apply general mode 1 or 2 on clean fields and confirm usage 0, optional, and non-derived. In mode 3 set `idx` from 0 to 1 and compare with the existing Reform single-field path.
- CACHE-10–13. From `[1,0,0]`, apply method 2 to `["group","amount"]` and check `[1,2,2]`. Read the editor for `"all"` to see the mixed value. Select 0 in that group editor and cancel it. Verify the draft stayed `[1,2,2]`. Apply 1 to `"all"` to get `[1,1,1]`.
- CACHE-14–17. From mode 3 with `[1,2,0]`, run six mode steps `0,3,1,3,2,3` and cancel the wizard. Verify the methods after each return to 3. In separate requests, apply mode 0, return to 3, apply 1 and return to 3, checking the reopened mode and methods each time. To test full cancellation, edit idx and the general mode, discard the draft, and check mode 3 and `[1,2,0]` after reopening.
- CACHE-19–20. Apply mode 3 with `[1,2,0]` on a clean source. Reopen and verify idx/group usage 3 and required, amount usage 0 and optional, and all three non-derived. Disable the idx method, apply and verify it becomes optional with usage 0 while group retains its flags.

The scope is manual caching on an inactive node. The exact node deactivation prompt is declined with Cancel. For an ambiguous response, inspect the original operation and visible wizard before another command.

# Scheduler task definitions

Use `dock_scheduler_jobs` in the prepared Studio 7.4.2 user profile. Pass a new
`operation_id`, the prepared `document_id` and `workflow_id`, and one
`command`. Use the scheduler page for task commands. `open` uses the visible
«Планировщик» button or navigator entry. `return` reactivates the prepared
«Сценарий» tab, including after task navigation. It returns no task rows.

- `list` reads the loaded tree, including its collapsed group. `refresh` waits
  for a fresh load. `expand` and `collapse` use the «Все задачи» expander.
  Use exact `package_path` or `jobs: [{user_name, guid}]` to narrow the result.
  `total_observed` counts the observed tree before the request filter.
  Report absence only if `complete: true`. `truncated: true` means the result
  hit its delivery limit.
- `select` checks the whole visible selection, up to eight jobs. Identify
  each task by its observed owner and GUID. Duplicate captions are allowed.
  Expand the task group and expose the target rows before selecting. A root
  selection conveys no authority to operate on its descendants.
- `inspect` reads one owned task through the four editor tabs and cancels.
  It returns main fields, trigger state, variable names and types, and run
  settings. `cancel_add` and `cancel_edit` inspect a draft and cancel. Optional
  `caption` and `description` can be previewed in those drafts.
- `create` uses the exact saved path of the prepared package when creating
  from the scheduler or on a saved package. Supply it in `package_path` or
  select it with `package_picker: "dialog"`.
  It creates a trigger-free definition. For an existing
  node, supply both `node_guid` and its exact observed `node_name` (empty for
  an unnamed node). The GUID cell's marker confirms selection.
- `create`, `cancel_add` and `cancel_edit` accept `node_selector_mode`
  (`tree` by default, or `table`), `node_filter` (string, empty or null to
  clear), and `named_only` (boolean). Table mode accepts `sort_by_guid` as
  `ASC` or `DESC`. With both node fields, `verify_mode_switch: true` checks
  the marked GUID in the other mode. Read `node_selector` for completeness,
  row count, active controls and the verified mark. Cancellation discards
  the picker selection. Preview from the scheduler requires a saved package.
- `create` and `cancel_add` accept `package_picker: "dialog"` to select the
  exact prepared saved `.lgp` by its verified file row. This supplies the path
  for `create`. Use `"cancel"` to open and dismiss the picker, checking the
  field stays as it was. A subsequent create still requires its saved path.
- `create` and `cancel_add` accept `entry_source`: `scheduler` (default),
  `storage`, `package_tree`, `packages_list`, or `canvas_node`. Open the
  contextual view and expose the exact prepared package row or node. Use
  a GUID and exact node name for a canvas or Navigator node. The editor
  must retain the prefilled package path and node key. For a whole-package
  target, both commands accept `whole_package: true`. Omit `node_guid` and
  `node_name` and use an entry source other than `canvas_node`. On a draft
  package, omit `package_path`. A draft can show a warning in the Navigator,
  a toast on the canvas, or no menu item in the Packages list. Report
  `SCHEDULER_DRAFT_PACKAGE_REFUSED` or
  `SCHEDULER_PERMISSION_REFUSED` as a refusal, with no task created.
- `edit` can change only the caption and/or description of an owned task
  with triggers or package saving enabled. It verifies all other settings
  before Apply and after reopening. `cancel_edit` verifies the four
  reopened tabs and the unchanged next start time. Conversion from a node
  to the whole prepared package requires empty triggers, package saving
  switched off, `whole_package: true` and its exact saved `package_path`.
  Check the persisted target and reopened editor before reporting the change.
- `disable` and `enable` address the full supplied selection. Choose rows
  with the same initial enabled flag. Enabling requires empty triggers and
  package saving switched off in each task. `clone` makes an immediate
  independent copy of one owned task after checking all four tabs for
  trigger and save settings. The copy inherits the source's enabled flag.
  Check the returned `affected` GUID before referring to the copy.
- Use `delete` only for an explicit request to remove the listed owned tasks.
  It requires a fresh complete active-session read tied to that selection,
  verifies that the jobs are idle before opening and confirming the dialog,
  and chooses «Только удалить». It refreshes and checks the surviving GUIDs.
  `cancel_delete` chooses «Отмена» and checks that every definition remains.
- `open_package`, `open_node` and `show_file` use the menu of one owned task.
  `open_node` checks the node GUID and its visible shape. `show_file`
  verifies the selected file and directory.

Task commands do not run jobs or save packages. The tool refuses uncertain
targets, unavailable permissions, incomplete stores and foreign changes.
On a known path error, the tool acknowledges the dialog once, cancels the
editor, and checks that the task tree is unchanged before returning
`SCHEDULER_APPLY_REFUSED`. Never repeat Apply to get past a path error.
For an ambiguous effect, use `dock_operation_inspect` with the original ID.
If recovery is offered, observe the prepared scenario and use
`accept_observed_state` with that observation. An
`observed_state_accepted` receipt reports the observed task tree. Check it
before taking further action.

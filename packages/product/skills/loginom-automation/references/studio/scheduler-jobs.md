# Scheduler task definitions

Use `dock_scheduler_jobs` in the prepared Studio 7.4.2 user profile. Pass a new
`operation_id`, the prepared `document_id` and `workflow_id`, and one
`command`. Use the scheduler page for task commands. `open` uses the visible
«Планировщик» button or navigator entry. `return` reactivates the prepared
«Сценарий» tab.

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
- `create` requires `package_path` equal to the exact saved path of the
  prepared package. It creates a trigger-free definition. For an existing
  node, supply both `node_guid` and its exact observed `node_name` (empty for
  an unnamed node). The node must be rendered in the selector tree. Use the
  GUID cell's selection marker. `cancel_edit` can take the same two node
  fields to test cancellation of the node picker.
- `edit` changes the caption and/or description of one owned trigger-free
  task. For intentional conversion to the whole prepared package, use
  `whole_package: true` and its exact saved `package_path`. Check the
  persisted target and reopened editor before reporting the change.
- `disable` and `enable` address the full supplied selection. Choose rows
  with the same initial enabled flag. Enabling requires empty triggers and
  package saving switched off in each task. `clone` makes an immediate
  independent copy of one disabled, trigger-free task. Check the returned
  `affected` GUID before referring to the copy.
- Use `delete` only for an explicit request to remove the listed owned tasks.
  It requires a fresh complete active-session read tied to that selection,
  verifies that the jobs are idle before opening and confirming the dialog,
  and chooses «Только удалить». It refreshes and checks the surviving GUIDs.
  `cancel_delete` chooses «Отмена» and checks that every definition remains.
- `open_package`, `open_node` and `show_file` use the menu of one owned task.
  The latter two check the node or file selection after navigation.

Task commands do not run jobs or save packages. The tool refuses uncertain
targets, unavailable permissions, incomplete stores and foreign changes.
Creation from an arbitrary context menu and selection of an unrendered node
require additional Studio evidence. If Apply shows
a path error, review the original operation and correct the target before
trying again. An unknown effect requires `dock_operation_inspect` with the
original ID. Never repeat Apply to get past a path error.

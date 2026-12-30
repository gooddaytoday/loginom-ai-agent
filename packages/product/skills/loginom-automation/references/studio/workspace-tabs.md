# Workspace tabs

Use `dock_workspace_tabs` in a prepared Studio 7.4.2 document. Pass `document_id` and the current `workflow_id` if available. Share URL package pages may lack a workflow. Use a fresh `operation_id` each step. A successful action's `observation_id` can authorize the next step. Read again after an external action or stale observation.

## Read and navigate

- `inspect` reads the whole ExtJS workspace strip, including partly or fully clipped headers and an empty strip. Each entry has the header ID, its associated card, full caption, tooltip and close label if present, icon, form ID, focus, active state and available breadcrumb IDs. `package_index` indexes the same response's `packages` array and distinguishes drafts and packages with identical captions. A null index means no package was bound to that card. The array includes packages with zero tabs.
- `select` takes the observed `tab_tid`. `tab_key` takes `direction: "left" | "right"` and sends the corresponding arrow to the active header with a verified neighbor. Read `active_tab_tid`, `active_focus`, form and path after switching. Select the prepared graph again or rebind through `dock_prepare` before graph operations that require the active prepared workflow.
- `home` reaches «Начало» through the avatar even when the strip is empty. `about` reaches «О программе». Repeat calls reuse a card already active.
- `history` takes `direction: "back" | "forward" | "up"` and uses the active card's navigation controls. `breadcrumb` takes the observed `crumb_tid` of an ancestor in that card. Compare the returned path. An unexpected tab or package change makes the result unverified.
- `scroll` takes `direction: "left" | "right"` and moves the strip viewport while preserving the active card. `scroll_left` and per-tab visibility record the result.
- Use `dock_prepare` with `intent: "existing_workflow"` and `graph_navigation` to enter or leave a prepared submodel. Ctrl+Enter can replace «Начало» while retaining the parent. Use `return_parent` for Ctrl+Backspace from a prepared child with a bound parent. The child remains open. Use the resulting active card plus a verified workflow reference before sending graph actions.

Only `inspect` runs without `observation_id`. Movement and close operations stop on a blocker, an active text editor such as F2, or a stale or mismatched package route. `route_consistent: null` means the address had no package hash to compare. For Share links use `dock_package_open_url` and verify the resulting card. Changing the browser hash can leave the prior package displayed.

## Home and Packages

- On active Home, use `home_create_draft`, `home_open_file` (assigned `package_path`), or `home_dialog_cancel` (`dialog: "create" | "open"`). Use `modifier: "plain" | "ctrl"`. Ctrl retains Home. Edit and save managed drafts with `dock_prepare`.
- In Studio 7.4.2, closing Home with other tabs open can leave a new draft inactive (`WORKSPACE_HOME_OPEN_SCOPE_CHANGED`, `AMBIGUOUS`). Stop and inspect the original operation first, or use `modifier: "ctrl"`.
- `inspect` returns `recent` for the assigned packages directory on Home. Use its exact `row_id` (the row's `id`) and `package_path` with `recent_open`. Use `plain`, `ctrl`, `middle` or `context` as `modifier`. Ctrl and middle retain Home. A failed Ctrl opening can affect the next ordinary opening (E020). For a verified file refusal, Dock chooses «Нет» and returns `FAILED` with `cleanup_complete: true`. Inspect again to continue.
- `recent_remove` takes the same row ID and path. It verifies all other history rows and compares the existing file's bytes and metadata up to 8 MiB.
- `packages` opens the Packages list in the navigator with `modifier: "plain" | "ctrl"`. An active list returns `package_list` with owners, selected IDs and command availability. `package_list_activate` takes an observed `row_id` and `gesture: "double_click" | "enter" | "ctrl_enter" | "alt_enter" | "shift_enter"`. A modified Enter keeps the list active.
- If the grid result is absent, re-observe the active form. Gestures need the exact rendered row.
- `package_list_open_cancel` opens the Packages toolbar file picker and cancels it, preserving the original list.

## Close

- `close` takes the observed `tab_tid` and clicks its own cross. The default `keep_package` answers «Нет» if Studio asks whether to unload the package. A closed header and a package still in memory are recorded separately.
- For the last tab of a modified package, `cancel_package_close` and `dismiss_save_prompt` exercise «Отмена» and the cross on the verified second question. The package stays in memory and the tab stays closed.
- `close_clean_package` on `close` allows the last card of one verified clean saved package to unload. `close_package` unloads one active, verified clean saved package and checks its entire tab cascade. The target must have no running nodes. `discard_package` is an explicit last-tab choice and requires `confirm_discard: true` from the user's request to discard those changes.
- Keep drafts by default. A false modified flag alone cannot authorize treating a draft as clean. For an explicit save, save separately with `package.save_checkpoint` or `package.save_as` and verify that result before closing. Choosing «Сохранить» during draft closure and then cancelling the filename picker can discard the draft (E073/E8001).
- Stop if a receipt is ambiguous. Inspect the original operation and its current Studio state before repeating an action. Treat `package_saved: false` as a statement about this operation only.

Compose other actions with their dedicated procedures, including `dock_module_scenario_open`, `dock_collaboration_share`, `dock_collaboration_autosave`, `dock_collaboration_workspace`, `dock_storage_browse` and `dock_preview_panel`. Read the workspace strip before and after the dedicated action to distinguish package, browser, preview and working tabs.

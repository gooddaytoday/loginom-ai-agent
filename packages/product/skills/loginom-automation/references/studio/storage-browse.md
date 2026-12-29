# Studio Files and Favorites

Use `dock_storage_browse` in the prepared Studio 7.4.2 session. Every call takes an
`operation_id`, a `command`, and the exact active `tab_tid` from the last successful observation.
Files commands take the exact current `directory`. `open` takes `/` as its destination.
Open Favorites with `favorites_open`. Use the returned active tab ID for subsequent calls. See [Favorites](storage-browse-favorites.md).

File paths are virtual Studio paths. Use the directories assigned during preparation. The Files
root can be inspected, with entries restricted to assigned paths. Moving to a parent outside those
directories is refused. To enter a nested assigned root, use `navigate` with that exact
`destination`. File and folder names are case-sensitive. Request the exact name from the model.

| Command | Parameters and result |
| --- | --- |
| `open` | Return the active Files root at `/`. In the root, reuse the active tab without clicking; from a Files subfolder, confirm a new root tab. From the prepared scenario or Favorites, confirm a new tab or verified reactivation of an existing Files root. |
| `inspect` | Read the complete model in native table order. Returns typed names, paths, sizes, times, read-only status, visible columns, sorters and available controls. The optional `tree` reports loaded assigned nodes of the visible navigator. |
| `navigate` | Supply `destination`. Enters a rendered exact child folder, returns through a visible ancestor breadcrumb, or enters a configured root through the address field. |
| `refresh` | Re-read the same directory. Requires a new load generation and checks retained selection and marks against the new model. |
| `select` | Supply exact `name`. Select and focus that single rendered row. |
| `extend` | Supply exact `name` from one focused, selected, unmarked anchor. Ctrl-click adds the target, marks both and focuses the new row. |
| `check` | Supply exact `name` and boolean `checked`. Change that row's mark. |
| `check_all` | Supply boolean `checked`. The native header checker includes the parent row. For a partial group, request `false` first and then `true` if needed. |
| `range` | From one focused and selected anchor, supply the rendered endpoint `name`. The range follows current table order and includes both ends. |
| `move` | Supply `movement` as `first`, `last`, `previous` or `next`. Moves within the current order when the target is rendered. |
| `search` | Supply the whole `query` on each call. Returns matches in table order and focuses the first match from the current focus with wraparound. Empty query resets this request's search. No match preserves the choice. |
| `sort` | Visible `column`: `name`, `type`, `path`, `size`, `modified`, `read_only` or `checked`. Set `direction` to `ASC` or `DESC`. Omit it to toggle. Returns the header, sorters and row order. |
| `column` | Supply `column` and boolean `visible`. Set visibility through the Columns submenu. The last visible column stays available. |
| `context` | Supply `name` for one rendered row, `group: true` for the verified group, or omit both for the table background. Returns observed menu commands and closes the menu. |
| `full_paths` | Supply exact `name` or use the verified current selection. Returns text in table order, with LF between paths and trailing slash on folders. |
| `open_package` | Supply the exact `.lgp` `name` in the assigned packages directory. Returns the active tab and the package's verified path, read-only status and whether it was already open. |
| `return` | From Files or Favorites, reactivate the prepared scenario tab. Both tabs stay open. |
| `cancel_service` | With a single exact LGP already selected, supply `name` and `service` as `publish` or `job`. Verifies the package field and uses the form's cancel control. |
| `share` | Read the current Files page's absolute and relative Share fields and close the popup. At the root only the absolute field is visible. |

Use `column` to show hidden sort columns (`path`, `read_only`). A matching arrow and store
sorter need no click. Initial name order has no arrow. Inspect unconfirmed sorts by operation ID.

A complete model can contain rows that are outside the current virtual viewport. `rendered`,
`focused`, `selected` and `checked` describe separate states. A row gesture requires a visible
name cell bound to the exact record. Use a fresh observation after changing tabs, paths, sorting,
or columns. Use `dock_storage_list` for inputs listing with source references and
`dock_storage_source` for an exact supported input reference. Honor their `complete` and
`truncated` flags.

From Favorites, reactivation requires a single existing Files root even when other Files tabs
show subfolders. The operation verifies the same native tabs, forms and prepared session before
reporting the complete root model.

`full_paths` and `share` return text to the caller. System clipboard writes require a separately
admitted clipboard workflow. Package activation preserves the preparation receipt and does not
grant a new writable scenario binding. Save, Save As, file changes, profile cleanup, service
submission and task launch are outside this tool's permissions.

For a missing or ambiguous acknowledgment, call `dock_operation_inspect` with the original
`operation_id`. If it offers `accept_observed_state`, use `dock_workspace_observe` on the bound
target tab from `output.outcome.output.recovery_tab` in the inspect reply, or on the original tab
if that field is absent. Call `dock_operation_recover` with the original `operation_id`, that
`observation_id`, a new `recovery_operation_id`, and `strategy: "accept_observed_state"`. This
checks the original result in the bound Studio session without dispatching a gesture. A foreign
context, unfinished dialog, unproven result, or observation on a different tab leaves the
operation pending. Keep the original operation ID.

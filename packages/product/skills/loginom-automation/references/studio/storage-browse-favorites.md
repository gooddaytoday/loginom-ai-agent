# Studio Favorites

Use `dock_storage_browse` in the same prepared Studio session. Supply an `operation_id` and the
exact active `tab_tid` for every call. Use the tab ID returned by a successful navigation.

| Command | Parameters and verified result |
| --- | --- |
| `favorites_open` | From Files, pass the current `directory`. From the prepared scenario, omit it. Opens the exact Favorites entry in the active Files tree or the shell Navigator. Expands the matching Files branch only when its native record is collapsed. |
| `favorites` | Omit `directory`. Reads the active Favorites mode and returns only assigned entries with verified `name`, full `path` and `kind`. Folder paths end in `/`. |
| `favorites_view` | Omit `directory`. Set `view` to `tile` or `table`. Checks the same roster of paths and identities after switching. |
| `favorite_add` | First read Favorites, then use `open` to open Files from that tab and navigate to the exact source directory. Supply the Files `directory` and exact `path`. Requires the same complete Favorites store and one mounted file or folder row. Returns to Favorites and reports `added` or `already_present`. |
| `favorite_go` | Omit `directory` and pass the exact `path`. A folder opens itself, a file opens its containing folder. The returned Files listing gives actual selection and focus. A missing file keeps its bookmark by default. Pass `on_missing: "remove"` only on explicit request to remove that one stale bookmark. |
| `favorite_remove` | Omit `directory`. Pass exact `path` and explicit `confirm: true` to remove one bookmark or `confirm: false` to open its confirmation and cancel. |
| `favorite_clear_cancel` | Omit `directory`. Opens the background confirmation and selects “Нет”. Verifies the complete roster. Requires visible background in the active Favorites list. |

Match bookmarks by full path, including the folder slash. Equal names can identify different
entries. The visible row must map back to the same native record before a row action. All
bookmark writes affect the current profile. Both missing-file answers and explicit removal
check the dialog, the exact selected bookmark and the full roster before and after the answer.
A visit to a bookmarked package's containing folder can be followed by `open_package` on
the verified LGP in the assigned packages directory.

Use `return` to activate the prepared scenario or `open` with `directory: "/"` for a new Files tab.
A foreign dialog or unverifiable result leaves the action pending if a gesture may have run.
Inspect the original `operation_id` through `dock_operation_inspect` after a lost reply.

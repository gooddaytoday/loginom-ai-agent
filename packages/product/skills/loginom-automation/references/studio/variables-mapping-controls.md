# Inspect and synchronize variable inputs

Use the prepared writable workflow, exact node ID, and a fresh operation ID
with [`dock_variables_mapping`](variables-mapping.md). For an input port use
`kind: "mapping"` and the observed `port` index or `"control"`.

On the control input, use `kind: "mapping", port: "control"` for `inspect`,
`find`, `add`, `remove`, `link`, `sync`, `auto_link` and `set_autosync`.
`kind: "control"` accepts only `show`, `hide` and `default`. The `default`
change edits an existing unlinked row. Create a missing row first with
`kind: "mapping", port: "control", change: "add"`.

| Change | Additional arguments | What to check |
| --- | --- | --- |
| `inspect` | Optional exact `name` | `source_count`, `target_count`, `links_available`, `link_count`, and the first 12 pairs. With `name`, compare available native target properties, including label, type, description and link flags. If Studio hides the autosync control, its state is omitted. |
| `find` | `side: "source"` or `"target"`, single-line `query` | `match_count` and the first 12 matches from the native label search. Dock clears the field and verifies the original order and pairs before closing the wizard. |
| `auto_link` | | Applies the Links command to pair existing same-name, same-type rows. Confirm the pairs in the reopened wizard. |
| `sync` | | Runs synchronization once. Check the returned pairs and verify that `autosync` kept its prior state. |
| `set_autosync` | Boolean `enabled` | Reopens to verify the requested switch state and the settled pairs. Disabling preserves existing links and definitions. |
| `cancel_remove` | Exact `name` | Tries removal in the draft, declines an owned removal prompt if one appears, and closes without applying. Reopens to confirm the same rows, pairs and autosync state. Also available in the two local scopes without `port`. |

Synchronization requires a complete inventory. Dock aborts the draft if
existing definitions disappear or change unexpectedly. If enabling autosync
or synchronizing adds rows, each new target must have a verified source of the
same type. The tool verifies the settled result after applying and reopening.

For an active node, port editing can produce a deactivation prompt. Dock
declines it. If deactivation is requested, run
[`dock_scenario_execution`](scenario-execution.md) with
`mode: "deactivate_node"` for that node first, then open the editor.
If a read activates the node, run `deactivate_node` before removing a local
variable in the `scenario` or `submodel` scope.

These commands address normal variable inputs and the visible control input.
Check the source node for a reference node's output configuration. The
derived-output excluded group and its restoration have a separate Studio
editor.

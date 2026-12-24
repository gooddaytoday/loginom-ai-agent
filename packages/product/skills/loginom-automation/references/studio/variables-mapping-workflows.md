# Inspect and synchronize variable mappings

Use `dock_variables_mapping` in the prepared writable workflow with a fresh
operation ID and the observed node ID. For an input, pass `kind: "mapping"` and
the native `Input_Var` index or `port: "control"`.

| Change | Additional arguments | Verification |
| --- | --- | --- |
| `inspect` | Optional exact `name` | Source and target counts, the first 12 pairs, and target metadata when a name is requested. |
| `find` | `side: "source"` or `"target"`, single-line `query` | Searches labels case-insensitively. `match_count` covers the full result. The public reply contains up to 12 whole matches and sets `matches_truncated` if any are omitted. Dock clears the filter and checks the original inventory. |
| `auto_link` | | Uses the active Links toolbar. Studio pairs compatible unlinked rows by case-insensitive name first and then by label. Definitions and existing pairs are preserved. |
| `sync` | | Runs synchronization once and keeps the autosync switch state. An automatically generated optional row can disappear when its source is lost. Manual and inherited definitions are verified. |
| `set_autosync` | Boolean `enabled` | Reopens to check the switch and resulting pairs. Disabling preserves definitions and links. |
| `cancel_remove` | Exact `name` | Declines an owned prompt and closes the draft. Reopens to verify rows, links and autosync. Also available in the two local scopes without `port`. |

For a derived variable output, observe its `variable_outputs` and pass
`kind: "derived_output"`, the native `Output_Var` index as `port`, and the
observed `port_guid`. The output must open `DerivedVariablesOutputSocketWizard`.
Configure a reference node's output at its original owner.

- `inspect` reports `excluded_count` and, with `name`, the target's group and
  available properties.
- `exclude` moves one eligible working row named by `name` to «Исключенные».
  Studio may disable the command for computed rows.
- `restore` deletes the named exclusion and synchronizes once. It requires a
  same-name, same-type source in the opened wizard and verifies that the row
  returns linked to that source. Other excluded rows stay excluded.
- `remove` deletes one unused, optional working row named by `name` and checks
  that Studio disabled autosync. Use `sync` separately to resynchronize through
  the available sources and verify any returned row.

Dock checks the whole inventory before applying and after reopening. If a node
must be deactivated before editing, use
[`dock_scenario_execution`](scenario-execution.md) with `mode: "deactivate_node"`
for that node. To check a count on the canvas, enable output counts with
`dock_scenario_ports_order` and activate the node after applying each intended
mapping state. Configuration, activation and package saving are separate actions.

Studio 7.4.2 repeatedly reports that the node is temporarily unavailable when editing local variables inside a submodel with a parent row (`VARS-188`).
Decision `studio-pr2123-owner-c16-split-vars188` excludes this case from confirmed capabilities.
Dock still refuses the edit while the node is locked.

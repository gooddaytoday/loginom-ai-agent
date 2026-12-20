# Connections workbench and scenario

Use `dock_connection_ui` from the prepared root scenario in Studio 7.4.2.
Pass `operation_id`, `document_id`, `workflow_id` and one action. Each
successful action returns to the scenario with `package_saved: false`.
Creation and graph edits affect the open package in memory. Inspection and
search also work in read-only packages.

| Action | Arguments and result |
| --- | --- |
| `inspect_workbench` | Read the provider catalog, view and tree visibility, grouping, sort, filter flags, total/visible/hidden counts, ordered visible cards and six toolbar availability flags. |
| `create_blank` | Pass the exact catalog leaf as `provider_name` and optional manual `label`. Creates one inactive, untested card with an empty connection path. Returns its GUID. The limit is 200 cards per module. |
| `inspect_properties` | Pass `connection_id` or exact `label`. Reads the property tree for that card and restores the inspector. |
| `configure_view` | Send any nonempty combination of `view_mode: "tiles"\|"table"`, boolean `tree_visible`, `group_by: "none"\|"group"`, `collapsed_groups: string[]` or `expand_all_groups: true`, and `sort`. Sort is `"reset"` or `{field, direction}` using `label\|group\|path` and `asc\|desc`. Returns ordered visible cards and group states. |
| `search` | Pass `scope: "everywhere"\|"group"\|"label"\|"path"` and a nonempty safe `query`. Returns `matched`, the selected GUID when present and `hidden_in_collapsed_group`. A found row can remain hidden until its group is expanded. |
| `filter` | Pass `{field, enabled, value?}` using `group\|label\|path`, or `clear_all: true`. Returns updated counts, visible cards and per-field flags. Disabling a field clears its text. `clear_all` clears every field. Collapsed groups can still hide rows. |
| `inspect_scenario_connections` | Read connection references with source GUIDs, broken state and consumer links, derived connection nodes with ports, and the current module palette. |
| `add_derived` | Pass `connection_id` or exact `label`. Adds one derived connection node from `Текущий модуль` and returns the node GUID, source GUID and ports. In Studio 7.4.2 the ports include `Input_Var-0` and `Output_Connection-0`. |
| `repair_reference` | Pass the existing reference's `node_id` and `target_connection_id` or exact `target_label`. Use a target in the current module. Use it for existing bindings and broken references. The repaired node retains its GUID and consumer links. |

Studio 7.4.2 saves only the grouping toggle (`group_by`). Use `group` for the
built-in connection group and `none` for a flat list. Inspection may
report `label` for an existing view grouped by its label column.
Individual group collapse states (`collapsed_groups`) apply while the
Connections tab is open and reset when it is reopened.

Use GUIDs when labels are duplicated or redacted. Keep manual labels and
search/filter text to 200 characters. Use ordinary names or nonsecret
substrings, without Studio delimiters. Tool replies omit connection paths,
URLs, credentials, filter/search terms and derived labels containing
connection details. `label_redacted` and `value_redacted` mark hidden
content. Inspector values are limited to known non-sensitive flags. For counts, visible rows are the filtered rows in expanded groups.

Provider-specific settings, testing and activation use their corresponding
connection tools. For a usual reference creation use
`dock_connection_card` with `add_reference`. If a mutation is unconfirmed,
inspect the original operation and scenario before retrying.

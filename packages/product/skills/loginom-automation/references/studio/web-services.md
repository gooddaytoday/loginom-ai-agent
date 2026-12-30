# Studio Web Services registry

Use `dock_web_services` in a prepared Studio 7.4.2 workflow. Pass its exact
`document_id` and `workflow_id` and a fresh `operation_id` for each request.
Adding, editing, updating and ending a publication require a writable
prepared workflow. Follow [workspace preparation](../../SKILL.md).

## Inspect and navigate

- `list` reads the Web Services entry, toolbar availability, root selection
  and publications with their methods. `refresh` rereads the registry.
- Before `add`, use `list` or `refresh` without `file_name` and check for
  the exact path in `publications[].file_name`. Use `list` with `file_name`
  only to read the context menu for exactly one existing publication.
- If a Viewer cannot see Web Services, `list` returns
  `web_services_available: false` to indicate an unavailable registry,
  never an empty registry.
- `expand` and `collapse` take a root's exact `file_name`.
- Root status comes from `icon_cls` and `is_file_access`. An orange root
  can still have file access. Check the returned exact file path, version,
  namespace, auto-refresh and MCP flag. A method's `file_name` is a label,
  with the effective label also returned in `label`.
- Use `navigate` with `navigation` set to `show_in_published`,
  `open_package`, `reveal_in_explorer` or `open_node`, and the root
  `file_name`. For `open_node` also pass the exact `global_node_id` from
  that root's children. Studio invokes the method command on the path/label
  cell. The receipt reports the observed destination before restoring the
  original workflow.
- On an empty registry Studio may leave the publication controls enabled
  after the last removal. A target still needs one exact matching root.

## Add, edit and cancel

- `add` takes the exact absolute server `.lgp` path in `file_name`, such
  as `/Temp/tmp-ws-run-demo.lgp`. Use `package_source: "open"` (default)
  for an already open file, `"file"` for a closed saved file, or
  `"packages_list"` to open the form from the Packages list. The file
  picker commits the path before publication. A draft can be inspected with
  `apply: false` and no path. Applying a draft returns `PUBLICATION_DRAFT`.
- To read all four namespace previews before manual input, use
  `compare_namespace_modes: true` with `file_name`, `namespace_mode: custom`
  and `custom_namespace` on `add` or `cancel_form` with `form: "add"`.
- `edit` binds to the same locked file. The optional `name` and
  `namespace` identify the existing root. Use `namespace_mode` to change
  the settings. Values are `common`, `package`, `package_version` and
  `custom`. Use `custom_namespace` only with `custom`. Studio rejects
  an empty namespace at submission and accepts literal non-URI text.
- Set `publish_mcp_server` when the user requests changing the MCP flag.
  Studio enables and locks the auto-refresh setting. The receipt includes
  the form preview and verified publication settings. For explicit
  inspection or cancellation, use `apply: false` on add/edit or
  `cancel_form` with `form: "add"` or `"edit"`.
- `PUBLICATION_DUPLICATE` indicates a published path or Studio's
  duplicate-name refusal. `PUBLICATION_NO_METHODS` is a warning on a
  successful registration with zero published methods.

## Update or end a publication

- Use `update_publication` with an exact `file_name` for one accessible
  root. Studio rereads the saved file. Unsaved editor changes stay in
  the editor.
- Use `finish` with `confirm: true` only when the user requests ending
  that publication. Pass an exact `file_name` and use the observed
  `name` and `namespace` when available. Studio normalizes
  `tmp-ws-<run>-*` to `tmp_ws_<run>_*` in the publication name and
  generated namespace suffix, while retaining the path and Cyrillic
  spelling. After confirmation require `removed: true` and
  `remaining_match_count: 0`.
- To decline the native confirmation, use `cancel_finish` or
  `finish` with `confirm: false` and the same exact target. Require
  `cancelled: true` and `remaining_match_count: 1`.
- Apply only at the user's request. The operator never clicks Save or Save
  As. A verified receipt reports `package_saved: false`. On an ambiguous
  outcome, inspect the original receipt and registry before a fresh request.
  The registry receipt describes Studio state. External Integrator execution
  has its own acceptance.

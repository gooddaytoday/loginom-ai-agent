# Manage Cube cards, reports and exports

Use `dock_visualizer_cube_manage` in a writable prepared Loginom Studio 7.4.2 scenario. Supply `operation_id`, `document_id`, `workflow_id`, `node_id`, `output_port` and `action`. Use the technical port suffix, for example `Output_Data-0`. Use [visualizers](visualizers.md) to create and configure a Cube.

`return_to_scenario` defaults to `true`. With `false`, a successful operation stays on the relevant surface. Success always includes `package_saved: false`. Use a new `operation_id` for a new operation. Repeating the same request with the original ID returns its recorded receipt. Inspect an unconfirmed operation before attempting another change.

## Cards

| Action | Parameters and evidence |
| --- | --- |
| `cards_list` | Read cards on the requested port. Each row has `view_guid`, `name`, `kind` and `output_port`. Check `cards_total` and `cards_truncated`. The response has up to 40 rows, subject to the response size budget. |
| `card_rename` | Supply `name` (1–200 characters). Verify the updated Cube label. |
| `card_clone` | Return `cloned_view_guid` for the newly added Cube. |
| `card_copy`, `card_cut` | Use the Studio clipboard. Cut leaves the original in place until successful paste. |
| `card_paste` | `target_node_id` and `target_output_port` default to `node_id` and `output_port`. Use a compatible output and return `pasted_view_guids`. |
| `card_delete` | Confirm deletion and verify that the selected GUIDs disappeared. |
| `card_delete_all` | Confirm deletion of all Cube cards on the requested port and return `deleted_total`. |

For a single-card action specify `view_guid` or let Dock select the only Cube on the port. `card_copy`, `card_cut` and `card_delete` also accept `view_guids` with 1–40 distinct Cube GUIDs in place of `view_guid`.

## Reports

Use the source Cube's `view_guid` and optional `group_path`, an ordered array of up to 12 group names (1–120 characters each). Use `[]` for the root.

- `report_add` adds the source to the given group. It defaults to the root and `create_groups: true`. Set `create_groups: false` to require existing groups. Check `already_in_group` on repeat placement.
- `report_show` finds the source's placement and lists that Cube report. With no `group_path`, Studio's first available placement is used.
- `report_open` opens that placement and returns `axes` (ordered technical names in `rows`, `columns`, `filters`) and a `matrix` from the report. Use `max_rows` (default 20, limit 50) and `max_cols` (default 10, limit 20). Check the matrix truncation flags. Use `return_to_scenario: false` to leave the report open. Reading leaves the axes unchanged.
- Before calling `report_open` with `transpose: true`, tell the user that Studio 7.4.2 swaps rows and columns in both the report and its source Cube with the same `view_guid`. After the warning, proceed with an explicitly requested transpose. If the user requires the source axes to stay unchanged, decline to transpose. The tool rejects `transpose: true` with `preserve_source_axes: true` before any browser action.
- `report_rename` takes `name` (1–200 characters) and verifies the new name on the source card.
- `report_reload` rereads report data and confirms it is ready. If Studio disables the command, it closes the menu and returns `VISUALIZER_PREFLIGHT`.
- `report_delete` removes the placement and verifies `source_card_retained: true` on the source visualizer form.

## Export

Use `action: "export"` and `format: "xlsx"` or `"html"` on a ready Cube. Studio exports the current summary using its current slice and layout. `repeat_headers` reports the existing setting. Files are limited to 25 MiB.

`file_name` is optional and defaults to `cube`. Supply 1–64 ASCII letters, digits, dots, underscores or hyphens, with no leading dot or `..`. The format sets the extension. A name already present gets a numbered suffix (`-2`, `-3`, …).

Check `export.relative_path` under `artifacts/cube-exports/`, `file_name`, `size_bytes`, `sha256`, `signature_verified: true` and `temp_cleaned: true`. XLSX requires a ZIP directory with `[Content_Types].xml` and `xl/workbook.xml`. HTML requires UTF-8 markup with no NUL bytes.

## Refusals

| Code | Condition |
| --- | --- |
| `VISUALIZER_PREFLIGHT` | Studio scenario, node, port, or surface is unavailable. |
| `VISUALIZER_CARD_NOT_FOUND` | The requested Cube is absent on that port. |
| `VISUALIZER_CARD_REQUIRED` | More than one Cube matches a single-card action. |
| `VISUALIZER_INCOMPATIBLE_OUTPUT` | Studio refuses the destination port or the clipboard contains cards whose Cube type cannot be confirmed before paste. |
| `CUBE_CLIPBOARD_EMPTY` | Paste is disabled. |
| `CUBE_CARD_NAME_INVALID` | Rename requires a valid nonblank name. |
| `CUBE_EXPORT_UNAVAILABLE` | The Cube export command is disabled or absent. |
| `CUBE_EXPORT_FAILED` | Studio download or artifact publication failed. |
| `CUBE_EXPORT_INTERRUPTED` | The original temporary download is unavailable during verification. |
| `CUBE_EXPORT_INVALID_SIGNATURE` | The downloaded file failed format, size or file identity checks. |
| `CUBE_EXPORT_FILE_NAME_INVALID` | The supplied name violates the naming rules. |
| `CUBE_EXPORT_FORMAT_INVALID` | Use XLSX or HTML. |
| `CUBE_EXPORT_DIRECTORY_INVALID` | The artifacts path failed directory admission or cleanup. |
| `CUBE_REPORT_GROUP_INVALID` | A group path segment is invalid. |
| `CUBE_REPORT_GROUP_NOT_FOUND` | A required group does not exist. |
| `CUBE_REPORT_GROUP_CONFLICT` | Studio refused to create a conflicting group. |
| `CUBE_REPORT_NOT_FOUND` | No placement matches the source Cube and requested group. |
| `CUBE_REPORT_SHARED_AXES` | Transposing the report conflicts with preserving the source Cube axes. |
| `CUBE_MANAGE_UNCONFIRMED` | Inspect the original operation before retrying. |

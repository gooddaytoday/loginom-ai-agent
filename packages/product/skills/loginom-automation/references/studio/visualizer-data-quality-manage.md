# Data Quality cards, reports and local exports

Use `dock_visualizer_data_quality_manage` in a prepared writable Studio 7.4.2 scenario. Observe the graph and provide `operation_id`, `document_id`, `workflow_id`, `node_id` and the observed `output_port`, such as `Output_Data-0`. Use an active tabular output. Obtain fresh observations after manual edits. Use a new operation ID for each new request.

The operation never calls Save or Save As. Results include `package_saved: false`, `save: 0` and `save_as: 0`. `return_to_scenario` defaults to `true`.

## Cards

- `cards_list` lists Quality cards on the requested port with `view_guid`, name, kind and port. Check `cards_total` and `cards_truncated`.
- `card_add` always adds one new Quality card. The default name may already be in use. Use the returned `view_guid` to distinguish the cards.
- `card_rename` accepts `name`. `card_clone` returns the new `cloned_view_guid`. Select an existing card by GUID when multiple cards are present.
- `card_copy` and `card_cut` put the chosen cards on the Studio visualizer clipboard. Supply `view_guid` or distinct `view_guids`. Cut leaves the original cards in place until the paste.
- `card_paste` accepts `target_node_id` and `target_output_port`. Omitted destination fields default to the corresponding source fields. The clipboard must contain only Quality cards. For Cut, `node_id` and `output_port` must identify the original output. Pasting Cut cards back onto that output retains their GUIDs. `pasted_view_guids` includes the whole pasted selection.
- `card_delete` accepts `view_guid` or `view_guids`. `card_delete_all` deletes all Quality cards on the selected output. Deleting a source card can remove its linked reports. Only delete the cards the user requested.

## Reports

Use the source `view_guid` and optionally `group_path`, an array of exact group names from the root. Use `[]` for the root registration.

- `report_add` defaults to the root and `create_groups: true`. Set `create_groups: false` to require existing groups. Nested group creation registers the card in the final group. Repeated placement of the same card in the same group reuses the registration.
- `report_show` navigates to the matching registration and returns the bounded Quality listing. Use `return_to_scenario: false` to leave the group open.
- `report_rename` accepts `name`. Studio applies the label to the source visualizer too.
- `report_reload` uses «Перечитать данные» on the chosen registration. A disabled command returns `VISUALIZER_PREFLIGHT`.
- `report_delete` removes the registration from the requested group and verifies `source_card_retained: true`.

## Export

Use `action: "export"` and `format: "xlsx"` or `"html"`. Choose `target: "summary"` (default), `"discrete"`, `"continuous"` or `"detail"`. `calculate_if_needed` defaults to `true`. Choose `false` to require existing calculations. To export selected detail records, use the lower table «Детализация». If the table needs a selection, supply `field` (exact field label in «Сводка») and `metric` (for example `Пропуски` or `qvitNullCount`).

Files go to `artifacts/data-quality-exports/`. `file_name` defaults to `data-quality`. Supply 1–64 ASCII letters, digits, dots, underscores or hyphens, with no leading dot or `..`. Use the format's `.xlsx`, `.html` or `.htm` extension, or omit it. `overwrite` defaults to `false`. A successful export reports its relative path from `artifacts/`, byte count, SHA-256, format signature, and confirmed staging cleanup.

## Refusals

- `VISUALIZER_SCENARIO_REQUIRED`, `VISUALIZER_PREFLIGHT`, `VISUALIZER_VARIABLE_PORT`, `VISUALIZER_TREE_PORT`, `VISUALIZER_INACTIVE` and `VISUALIZER_INCOMPATIBLE_OUTPUT` require checking the prepared scenario, node or output.
- `VISUALIZER_CARD_NOT_FOUND` and `VISUALIZER_CARD_REQUIRED` require checking the card list and choosing an observed GUID.
- `DQ_CLIPBOARD_EMPTY`, `DQ_CARD_NAME_INVALID`, `DQ_REPORT_GROUP_INVALID`, `DQ_REPORT_GROUP_NOT_FOUND`, `DQ_REPORT_GROUP_CONFLICT` and `DQ_REPORT_NOT_FOUND` require checking the relevant Studio selection or group. Select the intended group explicitly when the card appears in several groups.
- Export refusals include `DQ_EXPORT_UNAVAILABLE`, `DQ_EXPORT_FAILED`, `DQ_EXPORT_INTERRUPTED`, `DQ_EXPORT_INVALID_SIGNATURE`, `DQ_EXPORT_FILE_NAME_INVALID`, `DQ_EXPORT_DIRECTORY_INVALID` and `DQ_EXPORT_EXISTS`.
- On `DQ_MANAGE_UNCONFIRMED`, inspect the original `operation_id` and observe the affected card, report or file before repeating the action.

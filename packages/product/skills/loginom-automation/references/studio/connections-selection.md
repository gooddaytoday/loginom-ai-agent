# Connection selection and preview

Call `dock_connection_selection` with a fresh `operation_id` and the prepared Studio 7.4.2 root scenario's `document_id` and `workflow_id`. The operation returns to Scenario after restoring the Connections workbench. Successful receipts have `package_saved: false`.

| Action | Arguments and result |
| --- | --- |
| `inspect_empty_menus` | Clears selection for inspection. Reads eight background commands, closes the menu with Escape, checks that the catalog has no filter and that Enter on the database category and one click on SQLite leave the inventory unchanged. Reads the empty inspector placeholder. |
| `select_and_inspect_menus` | Supply `mode` and optionally `view_mode: "tiles"` or `"table"`. Returns selected GUIDs, availability of six toolbar buttons, activation state and menu entries with `enabled` and check state where available. |
| `inspect_view_controls` | Switches between tiles and table and checks group headers, collapse state and selection. Reads the Label column menu and the sort split-button menu, then observes the grouping toggle. |
| `inspect_search_filter_dialogs` | Opens search and filter with Ctrl+F and Ctrl+D. Probes draft retention, reset, arrow navigation and input availability. Closes forms with Escape. Reports booleans and known scope names with `applied: false`. |
| `preview_delete_prompt` | Requires an editable package. Select `method: "row_cross"` for one card or `"delete_key"` for one to three. Returns the prompt's ordered targets after clicking **Нет** and verifying the inventory, statuses and selection. Success reports `confirmed: false`, `deleted: false` and `inventory_preserved: true`. |

For selectors use one of `connection_id`, `connection_ids`, `label` or `labels`. Labels must be safe exact names. Use distinct GUIDs for duplicate labels. The delete preview preserves duplicates in prompt order and replaces sensitive names with `label_redacted: true`. Use the selected GUIDs to distinguish rows with the same label.

Modes for `select_and_inspect_menus`

- `single` and `right_click` take one target. A right-click inside the current selection preserves it. With `menu_ctrl: true`, Ctrl+right-click adds an unselected target before the menu is inspected.
- `ctrl_toggle` takes one or more targets and toggles each against the original selection. `shift_range` takes two endpoints in the workbench order.
- `ctrl_all`, `clear` and `click_empty_bottom` take no targets. The bottom-click mode requires an exposed empty area.
- An optional `menu_target: "background"` or `"selection"` chooses where to right-click. Use `menu_ctrl: true` to hold Ctrl during the click. With multiple selected cards, a background click can open eight background or ten group commands. The observed `menu_kind` is `background`, `single` or `group`.
- With one selected card, `toggle_inspector_inputs: true` probes the Inputs branch. `inspector_inputs` gives `present: true` and the observed `expanded` state after the toggle, or `present: false` when the card has no expandable Inputs branch. It is `null` when no probe was requested.

Menu entry identifiers are Studio control IDs or fixed names such as `sort_ascending`, `reset_sort` and `columns`. The Label column menu reports unrecognized visible entries as `command: "unknown"` with available `data_tid` and `caption` fields or their `_redacted` flags. An unsupported or unobservable control can produce `NOT_APPLIED`. If cleanup or the original inventory cannot be confirmed, inspect the Studio session after `AMBIGUOUS` before retrying. Keep connection paths, credentials and applied search terms out of requests.

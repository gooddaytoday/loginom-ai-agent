# ML visualizer cards

Use `dock_visualizer_ml_manage` in a writable Studio 7.4.2 scenario prepared by `dock_prepare`. Pass a fresh `operation_id` and the prepared `document_id`, `workflow_id` and exact `node_id`. The default `return_to_scenario: true` returns to the graph. Use `false` when you need the opened surface for the next operation. Results are in `output.data`.

- `catalog` lists the available vendors and port GUIDs. Type 1 is «Компонент» and type 0 is a data port.
- The six `kind` values are `duplicates`, `cluster_profiles`, `coarse_classes`, `lin_regression_report`, `log_regression_report` and `binary_classification`. The two regression vendors have the same localized label. Use the vendor kind.
- `cards_list` lists cards on `port` (defaults to `"component"`). Pass the exact port GUID for a data port. Check `cards_truncated` before treating the returned list as complete.
- `card_add` requires `kind` and creates a new placement, including when a card of that kind already exists. On a confirmed incompatibility, inspect `compatible: false` and the target port before choosing another port.
- `card_open_check` returns `ready` for the specified card. A card can open with an empty view before its node has been run. `card_rename` accepts `name` and optional `cancel: true` to leave the prior name in place. `card_clone` returns the new GUID. Pass `view_guid` when multiple cards match.
- `card_copy`, `card_cut` and `card_delete` accept `view_guid` or `view_guids` for an explicit group, including cards on different ports. Cut initially leaves cards on the source. `card_paste` uses the native visualizer clipboard and `target_port` (defaults to «Компонент»). On an unconfirmed paste, inspect the original operation and both ports before deciding how to continue.
- `card_delete_all` with `confirm_all: true` clears every visualizer port on the node. Its receipt includes `deleted_total` and `affected_ports`. Use it for an explicit node-wide deletion.
- `report_add`, `report_show`, `report_rename` and `report_delete` target a source `view_guid` and an optional `group_path` array (default root). `report_add` requires `create_groups: true` for new groups in `group_path`, otherwise it returns `CHART_REPORT_GROUP_NOT_FOUND`. Pass `name` to `report_rename`. Verify `source_card_retained` after removing a report placement.
- `report_reload` is deferred to a separate PR because `entry.FStatus` can lag behind `model.FStatus` in Studio 7.4.2 `ReportsView`.

The operations leave changes in the open package. Check `package_saved: false`, `save: 0`, `save_as: 0` and `wizard: 0`. Use [Duplicates and Coarse Classes](visualizer-duplicates-coarse.md) or [Cluster Profiles](visualizer-cluster-profiles.md) to read the corresponding visualizer.

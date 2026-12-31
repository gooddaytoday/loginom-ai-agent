# Web Services method selection

Use `dock_web_method_selection` (WS-88) from a prepared Studio 7.4.2 scenario. Supply its `document_id` and `workflow_id`, a fresh `operation_id`, the publication's exact absolute Studio `file_name`, and the method's exact `global_node_id` from that publication. Use `dock_web_services` with `command: list` and no file filter to read the publication and its method IDs.

The operation locates one publication and one leaf under it, clicks the method's label cell, and clicks the label cell of its own publication root. It expands a collapsed target for the clicks and restores its expansion state. Missing or duplicate exact targets cause a refusal before either row click.

`after_method` and `after_root` each report the actual `selection` and the visibility and disabled state of `btnAdd`, `btnRefresh`, `btnEdit`, `btnUpdatePublication`, and `btnFinish`. Studio can keep the parent selected after the method click. A successful result verifies exactly one selected root with `leaf: false` after the parent click, an unchanged publication tree, return to the prepared scenario, and `package_saved: false`. `dock_web_method_selection` only reads the states of these five buttons. It never clicks them or changes any publication. The method is neither opened nor invoked.

# XSD schema-set connections

Use dock_connection_xsd (connection.xsd) on the prepared writable Studio 7.4.2 module. Supply operation_id, document_id and workflow_id from preparation. Create takes no card selector. For other single-card actions provide connection_id or an exact label, including an empty label where needed. Prefer IDs when labels repeat.

- create adds an inactive card. settings and file_ops are optional. An empty set is valid. The module limit is 200 cards.
- read returns settings, status and enabled controls. Opening an active card requires explicit allow_deactivate true and turns it off. This also applies when opening update or cancel.
- update applies settings and file_ops, then reopens the wizard to verify the result. refresh_title true uses the wizard's refresh control in custom mode.
- cancel can try the same edits and discard them. verify_stay_open true first declines closing, then accepts and rereads the original settings.
- test checks the applied settings from the connections list. Supply only the target. An all-active selection cannot be tested. Inspect test_passed, diagnostic and cards.
- connect activates the current configuration. from_wizard true uses the single-card wizard's Connect button. A successful wizard receipt can report an inactive card, for example untested when the path was applied and the directory is missing. Read status, active and any diagnostic. Inspect each card in a batch because activation can partially succeed.
- disconnect turns off active cards and reports each target's resulting status, including errors already present on inactive cards.
- reset_labels requires connection_ids and selects automatic label mode in the list. This differs from refresh_title in the wizard, which keeps custom label mode.
- delete takes either confirm_delete true or cancel true. Confirmed deletion is refused with CONNECTION_HAS_CONSUMERS if a target is referenced and with CONNECTION_CONSUMERS_UNVERIFIABLE if the scenario references cannot be fully checked. cancel true declines the confirmation and verifies the inventory.

Use connection_ids for a batch of 2–20 distinct GUIDs in test, connect, disconnect and delete. reset_labels accepts 1–20. The receipt reports cards in request order. Each card reports status as untested, on, off or error.

## Settings and file operations

settings accepts label_mode (auto or custom), title (up to 512 characters), comment (including an empty string to clear it) and files (an ordered target list). Supplying title selects custom mode unless already custom. An explicit empty title requires allow_empty_title true. Studio leaves the list label empty and can display “Набор XSD-схем” in the custom title field when reopened. Do not combine title with auto mode or refresh_title.

Each file entry is a path string or an object with path and optional path_mode (absolute or relative) and file_filter (xsd or all). Supply local Studio storage paths. Expressions such as %PackageFilePath%/schema.xsd require a saved package and relative mode with the picker in the package directory (XSD-166). A draft, absolute mode or a picker preview with an added directory prefix returns XSD_EXPRESSION_UNAVAILABLE. The wizard reports the stored path and the base file storage icon. The path-kind control can be disabled in an unsaved draft. URLs and UNC paths are refused with XSD_EXTERNAL_PATH_BLOCKED. Only use schemas and dependencies that the user has authorized.

file_ops runs after settings.files and accepts up to 50 operations. Indices are zero-based in the list as it stands at each step.

| op | Fields and behavior |
| --- | --- |
| add | path, optional path_mode, file_filter and cancel |
| edit | index, path, optional path_mode, file_filter and cancel |
| move_up / move_down | index of the row to move one position |
| remove | index of the row to remove |
| clear_all | confirm (false declines, true or omitted clears after confirmation). Works on an empty set. |

cancel true on add or edit dismisses the picker. A duplicate path returns XSD_DUPLICATE_PATH and discards the unapplied wizard changes. Moving paths uses the Up and Down buttons so Studio applies the visible order.

The operation never saves the package. Check package_saved false. After XSD_UNCONFIRMED, inspect the same operation_id and the prepared module before issuing another mutation. Use the separate package save action only on explicit request.

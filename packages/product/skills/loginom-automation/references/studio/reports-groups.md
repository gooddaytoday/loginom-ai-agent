# Reports groups

Use the prepared Studio 7.4.2 scenario and its `document_id` and `workflow_id`. Supply a unique `operation_id` for each new request.

- `dock_reports_list` reads the direct cards in `group_path`. Give the full path as exact group names starting at the package Reports root. Use `[]` for the root and drop the last name to read the parent. Each card has an exact `name` and a `kind` of `group` or `report`. An empty group returns `cards: []`. The tool reads the designer Reports form, including when a designer opens a package read-only.
- `dock_reports_groups` requires a writable package. With `action: "create"`, give the parent `group_path` and a `name` for one empty group. With `action: "group"`, also give `members`, an array of two or more distinct direct cards copied from the parent listing. Each member needs its exact `name` and `kind`. Groups and reports can be mixed. The new name must contain non-whitespace and fit within 5,000 UTF-16 code units. A report or a group with that name occupies it, including a selected member. Other branches can reuse the same name.

Success confirms a return to the prepared scenario. For a write, `cards` contains the verified direct composition of the parent and `members` contains the verified direct composition of the new group. `package_saved: false` means the changes are in the open package. Missing path segments require an explicit request to create a group.

For `REQUEST_REJECTED` or `NOT_APPLIED`, use the reason in the receipt to correct the request or restore the prepared scenario. If confirmation leaves the outcome ambiguous, inspect the original operation and both groups before any further write.

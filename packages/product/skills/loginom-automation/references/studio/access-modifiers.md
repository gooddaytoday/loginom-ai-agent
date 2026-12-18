# Studio access modifiers and package navigation

Use the prepared Studio 7.4.2 package and current scenario. Pass a unique
`operation_id`, the prepared `document_id` and the current `workflow_id`.
A receipt reports changes in the open package. Package saving is a separate
operation and requires a user request. Consumer visibility checks belong to
developer and QA acceptance.

## Modules, references, search and properties

Call `dock_access_manage` with the corresponding `action`.

| Action | Additional input | Result |
| --- | --- | --- |
| `module_list` | — | Module `module_id` (UnitN), `guid`, `label`, `visibility`, `is_active`, and `available_actions`. |
| `module_create` | — | The new module and Studio's default `public` visibility. |
| `module_set_visibility` | `module_id` or `module_label`, `visibility` | Updated module. Levels are `private`, `internal`, `public`. Studio refuses `protected` and `published` for modules. |
| `module_rename` | `module_id` or `module_label`, `new_label` | Updated label with the same GUID and visibility. Use the returned `workflow_ref` if the renamed module owns the active scenario. |
| `module_delete` | `module_id` or `module_label`, `confirm_delete: true` | `remaining_modules` and `active_scenario_removed`. Use the replacement `workflow_ref` if returned. With zero modules, Studio remains on the package list. |
| `reference_list` | — | Each link's `name`, `hint_path` and `version_mask`. |
| `reference_add` | `package_path` or `open_package_name` | Link to a saved provider. A server path adds a link through the form. A draft provider, duplicate link or cycle is refused. |
| `reference_set_version` | `name` or `hint_path`, `version_mask` | Updated link. If the editor is read-only, Studio refuses the change. |
| `reference_delete` | `name` or `hint_path`, `confirm_delete: true` | Deleted link and confirmation text. |
| `find_object` | `object_type` (`node`, `connection`, `component`), `search_by` (`label`, `name`, `guid`), `query` | `found`, the result row if found, and `effective_search_by`. Studio switches name searches for connections and components to label searches. The operation restores the original Navigator view. |
| `package_properties_read` | — | `version`, `locale`, `use_base_package_file_storage` and per-field disabled flags. |
| `package_properties_set` | `locale` (code or displayed name) and/or `use_base_package_file_storage` | Reopened properties with the applied values. |

After deleting the last module, omit `workflow_id` for `module_list`,
`module_create`, reference actions, search and package properties. Use the
same prepared `document_id`. Creating a module in this state opens its
scenario and returns the `workflow_ref` to use in subsequent calls.

Use the module's `UnitN` or GUID when labels repeat. For package links use a
selector that identifies exactly one row. The list, search and properties read
actions can run on a read-only prepared package.

## Derived definitions and bases

Call `dock_derived_component` with a `change` object.

| Kind | Additional input |
| --- | --- |
| `create` | `node_id`, `allow_execute`, `allow_derived`. Optional `visibility`, `display_name`, `description`, `allow_duplicate`. |
| `list` | Optional `scope`: `module` (default) or `palette`. Includes visibility, targets, base availability, deletion eligibility and external origin. |
| `configure` | `vendor_id` plus at least one of `visibility`, `display_name`, `description`, `allow_execute`, `allow_derived`. |
| `delete_vendor` | `vendor_id`, `confirm_delete: true`. The receipt includes Studio's deletion confirmation text. |
| `recreate_base` | `vendor_id` of a local definition with a missing base. Returns the new `node_id`. |
| `restore_vendor` | `node_id` of the unbound instance and `vendor_path`, an array of the exact picker labels from branch to leaf. |

Definition levels are `private`, `protected`, `internal` and `public`.
Creation supports ordinary nodes and submodels. Execution, loop, reference
and system-boundary nodes cannot be bases. Keep at least one target flag
enabled. Set `allow_duplicate: true` only when the user requests another
definition for the same base. External definitions can appear in the palette
and can be instantiated when their target flags allow it. Configure and delete
target local definitions. Studio checks whether the selected local definition can be deleted and may refuse deletion if it is in use.

For an ambiguous receipt inspect the original operation and observe the
current Studio view before making further changes.

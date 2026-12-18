# Node access and wizard targets

Use `dock_submodel_access` in the active prepared scenario. Pass a new `operation_id` and the current `document_id` and `workflow_id` from preparation. Target an existing node by its exact `node_id` from a fresh graph observation. Open the scenario or submodel containing that node first.

## Read and change access (SCN-40, SCN-48)

Use `kind: "read"` with `node_id` for one node or omit it for the active canvas, returned as `nodes` with labels. Reading works on read-only packages without opening dialogs. Readback includes `modifier`, `name`, `name_editable`, `guid`, `visibility_icon`, `is_derived_instance`, and `supports_visibility`. GUIDs are uppercase in braces when available. `visibility_icon` is the canvas SVG filename or `null`.

Use `kind: "visibility"` with `node_id` and `modifier` in a writable package.

| Modifier | Studio | Scope |
|---|---|---|
| `private` | Закрытый | Current module |
| `protected` | Защищенный | Current module and its submodels |
| `internal` | Внутренний | Current package |
| `public` | Открытый | Consumers with a link to the package |
| `published` | Опубликованный | Published node in the owning package |

Enclosing submodels also need sufficient access. Set the modifier in the owning package. Consumer visibility checks are part of QA. Publishing the node through a web service is a separate operation.

The optional `name` sets the Studio identifier for `public` or `published`, including case-only changes. Omit it to preserve the identifier when moving between these levels. For unnamed nodes, `public` allows an empty name and `published` lets Studio generate one. Pass `name: ""` to clear a public name. Local modifiers clear the name. The receipt includes the actual `name`, `name_editable`, unchanged `guid`, `visibility_icon`, `previous_modifier`, and `previous_name`.

- `SUBMODEL_NODE_NOT_FOUND` means the requested read target is absent from the active scenario.
- `SUBMODEL_ACCESS_UNSUPPORTED_NODE` means a system boundary node has no modifier command.
- `ACCESS_NAME_NOT_ALLOWED_FOR_LOCAL_MODIFIER` means the request included a name for a local modifier.
- `ACCESS_PUBLISHED_NAME_REQUIRED`, `ACCESS_INVALID_IDENTIFIER`, `ACCESS_NAME_DUPLICATE_IN_SCOPE`, and `ACCESS_PUBLISHED_NAME_DUPLICATE` identify name refusals. Use the Studio message to correct the request. A confirmed validation refusal closes the message and form, restores the viewport, and leaves the previous modifier and name in place.

## Wizard targets (SCN-41)

`dock_submodel_access` (`list_targets`, `execute`, `reference`) requires an existing «Выполнение узла» or «Узел-ссылка» on the canvas.
`dock_node_apply` and `dock_action_describe` cannot create a blank wizard node. Use `dock_derived_component` to instantiate a derived component as an Execute Node. If the required wizard node is missing, tell the user and skip `dock_action_describe`.

- Use `kind: "list_targets"` with `node_id` and `wizard: "execute"` or `wizard: "reference"` in a writable scenario. Optional `text_filter` and `description_filter` use the wizard's search fields. The receipt contains up to 200 selectable `targets`, each with `path`, `text`, and `selectable`. The operation closes the wizard, restores the viewport, and leaves node settings alone. If opening the wizard requires deactivation, it returns `SUBMODEL_LIST_REQUIRES_DEACTIVATION` and declines the prompt.
- Use `kind: "execute"` on «Выполнение узла» and `kind: "reference"` on «Узел-ссылка». Pass `target_path` as the exact branch and target labels from the corresponding wizard, excluding its hidden root. For example, `["Узлы в текущем модуле", "Очистка"]`. Execute Node inherits inputs and outputs, and may return the selected or created `vendor_id`. Reference Node inherits outputs only. Both report `ports: {inputs, outputs}`.

An ordinary protected or internal node in the parent module can be visible in Reference Node and absent in Execute Node. For an Execute Node across that boundary, select an available derived component if the user requested it. Read the refusal code before choosing another target.

- `SUBMODEL_WIZARD_TYPE_MISMATCH` means the node's configuration wizard differs from the requested type.
- `SUBMODEL_TARGET_NOT_VISIBLE`, `SUBMODEL_TARGET_AMBIGUOUS`, and `SUBMODEL_TARGET_NOT_SELECTABLE` describe problems with the exact wizard path.
- `SUBMODEL_EXEC_FORBIDDEN` means Studio disallowed executing the selected component. `SUBMODEL_TARGET_UNAVAILABLE` means «Далее» stayed on the selection page for 2.5 seconds. After verified closure and viewport restoration, these refusals return `NOT_APPLIED` with `cleanup_complete: true` and `effect_possible: false`.

Execution and saving each require a separate request. These operations return `package_saved: false`.

For `AMBIGUOUS` (`SUBMODEL_ACCESS_UNCONFIRMED`), inspect the original `operation_id`, observe the same tab, and pass the new `observation_id` to `dock_operation_recover` with `strategy: "accept_observed_state"` and a fresh `recovery_operation_id`. Recovery can close the operation's dialog, restore the viewport and check the native result without repeating configuration. Keep the operation pending if Studio cannot confirm the result.

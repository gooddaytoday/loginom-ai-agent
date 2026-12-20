# Перенос табличной связи на занятый вход

`dock_scenario_link_retarget` переносит целевой конец связи в подготовленном редактируемом сценарии. Возьмите `document_id` и `workflow_id` из `dock_prepare`. Сверьте идентификаторы доком `dock_canvas_ports_read`. Для назначения укажите `target_node_guid` и ровно один селектор `target_port` (GUID, нативный токен), `port_index` или `port_name`. Занятый вход по умолчанию вызывает `SCENARIO_RETARGET_OCCUPIED` до жеста.

При явной просьбе о замене укажите `replace_occupied` с двумя разными GUID. `link_guid` внутри объекта — переносимая связь, `occupied_link_guid` — единственная связь, которую разрешено удалить с выбранного входа. Верхнеуровневый `link_guid`, если задан, должен совпадать с `replace_occupied.link_guid`. В этом режиме поля текущих концов заменяет идентификатор переносимой связи.

```json
{
  "operation_id": "replace-specified-link",
  "document_id": "prepared-document-id",
  "workflow_id": "prepared-workflow-id",
  "target_node_guid": "consumer-guid",
  "target_port": "consumer-input-guid",
  "replace_occupied": {
    "link_guid": "link-to-move-guid",
    "occupied_link_guid": "link-that-may-be-removed-guid"
  }
}
```

Dock проверяет обе связи и их концы в активном графе до выбора и перед отпусканием. Успех подтверждает неизменные GUID и концы всех прочих связей, прежний источник перенесённой связи, новый вход и исчезновение указанной замещённой связи. Квитанция содержит `link_guid`, `replaced_link_guid` и `package_saved: false`. При `AMBIGUOUS` проверьте исходную операцию через `dock_operation_inspect` и перечитайте граф. Живую проверку замены проводите на одноразовом графе с явно заданными связями.

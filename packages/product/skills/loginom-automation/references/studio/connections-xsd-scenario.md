# XSD в сценарии

Вызови `dock_connection_xsd_scenario` с новым `operation_id`, а также
`document_id` и `workflow_id` из `dock_prepare`. Действия относятся к открытому
холсту, в том числе внутри исходной или производной подмодели. После перехода
перечитай идентификаторы узлов. `list_palette` и `inspect_nodes` доступны в пакете
только для чтения. Результат содержит `package_saved: false`. Сохранение пакета
выполняется отдельной операцией по просьбе пользователя.

## Палитра и узлы

| `action` | Аргументы и результат |
| --- | --- |
| `list_palette` | Возвращает `connections` из текущего модуля и подключённых базовых пакетов. Смотри `scope`, `label`, `connection_id`, `package_name` и `module_name`, если они доступны. |
| `add_reference` | Выбери исходное подключение по `connection_id` или `label`. Для одноимённых карточек уточни `package_name` и `module_name`. Возвращает `node_id`, `node_kind: "reference"` и `port: "Output_Connection-0"`. |
| `add_derived` | Тот же селектор. Возвращает `node_id`, `node_kind: "derived"`, выход и `has_control_variables_port`. |
| `inspect_nodes` | Возвращает `nodes` с типом узла, числовым и строковым статусом, портами, `outgoing_xsd` и `incoming_control_variables`. |

Исходную карточку открывают в палитре через «Перейти к подключению»
(`mniGoToConnection`) или «Настроить подключение…» (`mniSetupConnection`)
в текущем модуле. После правки карточки используй `refresh_node`.

## Мастер производного узла

| `action` | Аргументы и результат |
| --- | --- |
| `read_node` | `node_id`. Читает `settings`, `use_base_file_storage_icon` и доступность `enabled.done`, `enabled.execute`, `enabled.view`. |
| `update_node` | `node_id` и локальные правки. `finish: "done"` применяет их в памяти, `finish: "execute"` выполняет из мастера и возвращает `output_status` (включая `partially_configured`). |
| `restore_node` | `node_id`. Выполняет восстановление исходной конфигурации и перечитывает `files`. |
| `refresh_node` | `node_id`. При доступной команде обновления перечитывает `files` и `output_status`. Неактивная команда даёт `XSD_SCENARIO_UNAVAILABLE`. |
| `view_node` | `node_id`. Проверяет переход на страницу визуализаторов и возврат в «Сценарий». |

`settings` содержит `label_mode: "auto" | "custom"`, `title`, `comment` и
упорядоченные `files` с полями `path`, `path_mode: "relative" | "absolute"`.
В `update_node` передайте `settings.files` целиком или примените
`file_ops` последовательно. `refresh_title: true` сбрасывает ручную метку до стандартной.

| `file_ops[].op` | Поля |
| --- | --- |
| `add` | `path`, `path_mode` |
| `edit` | `index`, `path`, `path_mode` |
| `remove` | `index` |
| `move` | `index`, `to_index` |

Индексы считаются с нуля по списку после предыдущей команды. Перестановка
использует кнопки «Вверх» и «Вниз». Сохраняй выражения
`%PackageFilePath%/schema.xsd` и `%DerivedPackageFilePath%/schema.xsd` как текст.
Для подстановки подключи управляющие переменные. Значок заголовка сообщает
о режиме базового файлового хранилища. Повтор пути даёт `XSD_DUPLICATE_PATH`.
URL и UNC-пути дают `XSD_EXTERNAL_PATH_BLOCKED`.

## Связи и удаление

- `link_xsd` принимает `source_node_id` XSD и `target_node_id` импорта или
  экспорта XML, «Разбора XML» или «Формирования XML». Можно указать наблюдаемый
  `target_port_tid`. Табличный вход даёт `XSD_INCOMPATIBLE_PORT`. Для замены
  связи передай `retarget: true`.
- `unlink_xsd` принимает те же два ID. Передай `cancel: true` для ответа «Нет»
  или `confirm: true` для подтверждения. Итоговое состояние отражает `linked`.
- `link_control_variables` принимает ID узла переменных и производного XSD-узла
  как `source_node_id` и `target_node_id`. Для «Переменных сценария» Studio
  использует выход переменных пакета. Скрытый `ControlVariables` открывается
  перед соединением.
- `delete_node` принимает `node_id` ссылки или производного узла.
  `cancel: true` сохраняет узел и связи, `confirm_delete: true` удаляет выбранный
  узел и его связи. Сверь `deleted` и обнови снимок сценария.

При `XSD_PALETTE_AMBIGUOUS` уточни пакет или модуль. При
`XSD_SCENARIO_UNCONFIRMED` проверь исходный `operation_id` через
`dock_operation_inspect` и перечитай сценарий.

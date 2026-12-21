# Цели выполнения, цикла и ссылки

В `dock_canvas_runtime_targets` передайте `operation_id`, `document_id` и `workflow_id` подготовленной вкладки Studio 7.4.2.

- `mode: read_target_config` с `node_id` читает привязку, метку, видимость и значение флажка собственной конфигурации. `target_path: null` означает пустую привязку. Допустимы `text_filter` и `description_filter`. Возвращаются видимые листовые цели и `load_limit: 4096`.
- `mode: set_save_own_configuration` принимает `node_id`, `save_own_configuration: boolean` и `action: apply | cancel`. У ссылки скрытый флажок даёт `NOT_APPLIED` / `SAVE_OWN_CONFIGURATION_HIDDEN`. Инструмент проверяет привязку и значение флажка при повторном входе.
- `mode: configure_target` принимает `node_id`, точный массив названий `target_path` из дерева и `action: apply | cancel`. Для очистки укажите `allow_empty: true` вместо пути. При применении пустого выбора Studio предупреждает об отсутствии цели. Результат содержит предупреждение и проверенную пустую привязку.
- `mode: loop_threads` с `node_id` и `action: read | apply | cancel` читает настройки вида цикла. Для изменения задайте `parallel_processing` и/или `max_threads`. Значение `autodetect` включает автоматический выбор. Целое должно удовлетворять нижней границе и валидатору мастера.
- `mode: palette_navigate` с `vendor_id` и `action: inspect | go_to_base` выделяет определение в палитре. `inspect` показывает доступность переходов. `go_to_base` проверяет GUID выбранного базового узла.

При `AMBIGUOUS` проверьте состояние исходного мастера перед повтором. Результат содержит `package_saved: false`.

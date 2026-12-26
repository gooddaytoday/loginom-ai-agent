# Входная схема дерева

Возьмите `document_id`, `workflow_id`, `node_id` и `port_id` из `dock_prepare` и `dock_canvas_ports_read`. Для каждой команды нужен `operation_id`.

`dock_canvas_ports_tree` работает с активной страницей мастера входного дерева. `inspect_tree` возвращает обе схемы и `auto_sync`. `parent` и `connected_to_index` указывают на позиции в массивах, нумерация с нуля. `index`, если доступен, возвращает нативный индекс в группе.

- `set_tree_auto_sync` принимает `enabled` и `disposition`, подтверждает флаг и сохранность схем.
- `add_tree_node` принимает `node_path` от корня до выбранного элемента, `relation: "child"` для контейнера или `"sibling"` для его последнего потомка, `new_node` и `disposition`. В `new_node` укажите `name`, `label`, `type`, `array` и `container`. Для контейнера задайте `type: null`; для листа подтвердите тип, предложенный редактором.
- `move_tree_node` принимает `node_path` из технических имён от корня до потомка, `direction: "up"` или `"down"` и `disposition`. Команда ждёт перемещения в обходе дерева и смены нативного индекса.
- `replace_tree_from_json` принимает `json` со строкой JSON, полный исходный снимок `expected`, `expected_target` и `disposition`. В `expected_target` укажите новый корень и потомков в порядке обхода. У каждой записи нужны `name`, `label`, `parent`, `type`, `array`, `container`. Перед заменой обе схемы должны быть без пар, автосинхронизация выключена. Используется режим «Из строки» и текущий шаблон даты в Studio.

При `AMBIGUOUS` проверьте прежний `operation_id` и текущее состояние мастера перед следующим действием.

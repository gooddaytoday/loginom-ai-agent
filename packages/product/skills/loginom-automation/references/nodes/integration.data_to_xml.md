# Формирование XML (`integration.data_to_xml`)

Узел Studio преобразует входную таблицу в документы по XSD. Табличный выход содержит строки XML и идентификаторы документов.

## Создание и привязка XSD

1. Создай пустой узел в подготовленном сценарии через `dock_node_apply` с `target.kind:"new"`, `target.type:"integration.data_to_xml"`, `mode:"add_only"`, `parameters:{}`, `inputs:[]` и `finish:"done"`. Используй `node_id` из подтверждённого результата.
2. Используй существующий узел-ссылку на набор XSD в том же сценарии. Работа с такими узлами описана в [справочнике XSD](../studio/connections-xsd-scenario.md).
3. Вызови `dock_connection_xsd_scenario` с `inspect_nodes` для поиска источника, затем с `link_xsd` для связи его с новым узлом. Укажи точные идентификаторы источника и цели. XSD-вход имеет суффикс `Input_Connection-0`, табличный вход в Studio 7.4.2 — `Input_Data-1`. Повтори `inspect_nodes` и проверь `link_id` и оба конца связи.

<!-- mode: xsd -->
## Режим `xsd`

Вызови `dock_action_describe` для `integration.data_to_xml` и `modes:["xsd"]`. В `dock_node_apply` укажи `target.kind:"existing"`, ссылку узла из текущего сценария, `mode:"xsd"` и `parameters.xsd_source_node_id` из `inspect_nodes`. Мастер открывается только с нативно подтверждённым ребром. Для нового табличного источника используй логический `inputs[0].input:0`. Оставь `mappings:[]`.

- `root:{name:"Order",namespace:"urn:example:orders"}` выбирает точный корень.
- `xml_links:{mode:"manual",fields:[{path:["Order","Item","Code"],field:"Item"}]}` адресует лист полным путём и связывает его с техническим именем столбца. Для атрибута укажи `@` в последнем сегменте. `mode:"automatic"` связывает по метке и типу, `mode:"clear"` удаляет все связи.
- `grouping:{mode:"all"}` формирует документ на весь набор, `{mode:"row"}` — на строку, `{mode:"field",field:"Group"}` — на значение столбца.
- Для полной выдачи в одной операции укажи `finish:"execute"` и `read:{ports:[0],coverage:"full",sample_rows:100,require_exact_numbers:true}`. Проверь `output.status`, полноту порта и связь с `execution_id` в квитанции. Результат ограничен окном строк, ячеек и байтов.
- Для замены входа передай новый источник к порту 0 с `replace_existing:true` в том же узле. Опусти `root`, `xml_links` и `grouping`, чтобы читать сохранённые значения. Сверь настройки и всю таблицу с результатом новой операции.
- После открытия сохранённого пакета заново получи ссылки узлов и XSD-связь в подготовленном сценарии. `finish:"close"`, `inputs:[]`, без других настроек кроме GUID источника XSD читает сохранённые настройки и закрывает мастер. Свежий вывод можно проверить отдельным `finish:"execute"` либо через `dock_node_read` с `source_operation_id` завершённого чтения того же узла. `execution:"execute"` запрашивает новое выполнение.
<!-- /mode -->

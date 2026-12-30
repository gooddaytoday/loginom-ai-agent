# Переменные в таблицу — в столбцы и в строки

<!-- mode: columns rows -->
Для преобразования набора переменных в одну строку таблицы выбирай
`dock_node_apply`, `target.type:"variables.to_table"`, `mode:"columns"`,
`parameters:{}`. Каждая переменная становится отдельным типизированным полем
табличного выхода 0. Имена, метки, типы и порядок берутся из источника.

Найди или открой заданный источник переменных в текущем сценарии. Возьми
NodeRef источника и номер выхода из `variable_outputs` графа для
`variable_inputs:[{source:NodeRef,output:наблюдённый_номер,input:0,kind:"variables"}]`,
при `inputs:[]`. Готовый Калькулятор переменных не перенастраивай: его тип в графе
может быть иконкой `bg-vendor-icon-calcvariables`. Табличный и управляющий
порты не заменяют порт переменных.
Готовый fixture можно открыть как заданный пакет. У «Переменных сценария»
выбери пользовательский порт 4. Его снимок даёт `dock_node_read`
с `read.variable_ports:[4]`.

Значения и формулы принадлежат источнику. Не создавай вместо преобразования
Калькулятор таблиц или JavaScript с переписанными константами. Не передавай
`variables`, `expressions`, `local_variables`, `bindings` или `layout` в параметры
этого узла. Для сохранения исходного порядка оставь `mappings:[]`.

Используй `finish:"execute"`, `read.ports:[0]`, достаточный `sample_rows` и
`require_exact_numbers:true`, затем дождись завершения той же операции.
Проверь всю строку, имена, метки и типы; NULL, пустая строка, FALSE и 0 различны.
Дата — гражданское время до миллисекунд, без добавления часового пояса.
Не утверждай точность, если чтение её не подтвердило.

`finish:"done"` применяет настройки без доказательства вычисленного результата;
`finish:"close"` отменяет черновик. Для повторного чтения завершённого узла
используй `dock_node_read` с его успешным `source_operation_id`, а не новый узел.
По просьбе выполни `package.save_checkpoint` и проверь квитанцию.

Для списка «имя, метка, значение» выбирай тот же `dock_node_apply`,
`target.type:"variables.to_table"`, `mode:"rows"`, `parameters:{}`, `inputs:[]`
и явный `variable_inputs` выше. Выход 0 содержит `Name string`,
`DisplayName string`, `Value variant`: одна строка на переменную в исходном
порядке. Оставь `mappings:[]`, чтобы сохранить эти три поля.
Укажи `sample_rows` не меньше числа переменных (до 100),
`require_exact_numbers:true`; проверь `cell_type` каждого Value, включая NULL,
и точную гражданскую дату с миллисекундами. Не своди Variant к тексту.

Поддерживаются непустые исходные наборы integer, real, boolean, string,
datetime и типизированный NULL. Сохранённый узел выполняй в его текущем режиме.

Меняй `rows` ↔ `columns` только через `dock_node_apply` с
`target:{kind:"existing",ref:NodeRef,type:"variables.to_table"}`. Укажи нужный
`mode` и `parameters:{}`, оставь `mappings:[]`, прежний `variable_inputs` и `inputs:[]`.
Укажи `finish:"execute"` и `read:{ports:[0],sample_rows:N,require_exact_numbers:true}`,
где N покрывает все строки (до 100). GUID узла, связь и её порты сохраняются.
При смене режима непустые `mappings` отклоняются до изменения. Настраивай
табличный выход 0 отдельным `dock_node_apply` с `mappings` в установленном режиме.

Порты переменных настраивай по запросу через `dock_variables_mapping`.
Только если `VARIABLE_MAPPING_REFUSED` требует деактивации узла, вызови
`dock_scenario_execution(mode:"deactivate_node")` с `operation_id`, `document_id`,
`workflow_id`, `node_id` владельца порта. Дождись подтверждения и повтори
маппинг с новым `operation_id`.

Правь переменные в самом источнике (`variables.user`, `mode:"values"`,
`finish:"done"`, `parameters.variables` / `parameters.remove`). Повтори расчёт
на том же узле через `dock_node_apply` в текущем режиме с `finish:"execute"`
и объектом `read` выше. Дождись свежего результата и проверь типизированный
`output.ports[0]` до смены режима. `dock_scenario_execution` такой результат не выдаёт.
Variant на входе и пустые наборы требуют отдельного назначения.
<!-- /mode -->

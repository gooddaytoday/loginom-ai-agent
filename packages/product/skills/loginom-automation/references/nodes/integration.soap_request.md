# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
`dock_node_apply` с `mode:"operation"` и `parameters.soap`. Для WSDL укажи `connection.wsdl:{kind:"url",url}` или `{kind:"file",source}`. `source` — `{kind:"storage",server_source_ref}` или `{kind:"verified_delivery",artifact_id,upload_operation_id}`. При повторе бери имя подключения из readback.

`operation` задаёт имена WSDL и `soap_version`. Для `no_input` используй `inputs:[]` и `input_mapping:[]`. `per_row` и `group_by_id` читают вход 0. Для группы нужен String/Integer ID и смежные строки. Пути листьев разделяй `>`.

Имитация — `diagnostics.simulation:{mode:"file",file_path:"…"}` с серверным путём SOAP XML. `label_separator` применяется с `composite_labels:true`.

`finish:"execute"`, `read.ports:[0,1,2]` читают данные, fault и диагностику. Для нового Execute по сохранённой конфигурации используй тот же NodeRef, `parameters:{}`, `inputs:[]`, `mappings:[]`.
<!-- /mode -->

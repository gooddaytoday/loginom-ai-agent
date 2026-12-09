# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
`dock_node_apply`: `mode:"operation"`, `parameters.soap`.
WSDL: `connection.wsdl:{kind:"url",url}` или `{kind:"file",source}`. `source`: `{kind:"storage",server_source_ref}` или `{kind:"verified_delivery",artifact_id,upload_operation_id}`. Имя подключения — из readback.

`operation`: имена WSDL и `soap_version`. `no_input`: `inputs:[]`, `input_mapping:[]`. `per_row` и `group_by_id`: вход 0. Для группы нужны String/Integer ID и смежные строки.
`output_fields`: пути через `>`. Нативный индекс повтора: `InspectResponse>Batch>Индекс_(Line)`.

`diagnostics`: только запрошенное. `produce_raw_output:true` — только по явной просьбе о сыром ответе/XML. Иначе опусти флаг. `produce_error_descriptions:true` — по явной просьбе. `ErrorCode` доступен всегда.
`simulation:{mode:"file",file_path:"…"}` — SOAP XML на сервере. `label_separator` требует `composite_labels:true`.

`finish:"execute"`, `read.ports:[0,1,2]` — данные, fault, диагностика. Execute сохранённого узла: тот же NodeRef, `parameters:{}`, `inputs:[]`, `mappings:[]`.
<!-- /mode -->

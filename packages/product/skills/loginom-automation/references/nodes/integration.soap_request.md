# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
## `operation`

В `dock_node_apply` укажи `mode:"operation"` и заполни `parameters.soap` по карточке типа. `operation:{service,port,binding,name,soap_version}` выбирает точные имена WSDL и версию `soap_1_1` (по умолчанию) или `soap_1_2`. Если мастер Loginom вернёт libxml2 3004, сообщи его текст.

`connection.name` находит подключение в модуле и по умолчанию задаёт метку нового. При повторном использовании бери сохранённое имя из readback. Для нового укажи `wsdl:{kind:"url",url}` (HTTP(S)) или `{kind:"file",source}`. Прежнее `wsdl_url` принимает HTTPS. Для файла укажи `source:{kind:"storage",server_source_ref}` из `dock_storage_list` или `{kind:"verified_delivery",artifact_id,upload_operation_id}` из подтверждённой доставки.

`reserve_wsdl:{mode:"on",source}` принимает тот же вид источника, что и `wsdl`. `wsdl_xslt:{mode:"on",source}` принимает проверенный XSL/XSLT с `kind:"file"`. `{mode:"off"}` выключает соответствующую настройку.

- Вызов без таблицы: `inputs:[]`, `request:{kind:"no_input"}`, `input_mapping:[]`. Операция должна допускать вызов без параметров.
- Вызов на каждую строку: подключи таблицу к `inputs[].input:0`, установи `request:{kind:"per_row"}`. `input_mapping:[{path,field}]` связывает лист WSDL с точным техническим именем столбца.
- Группы: `request:{kind:"group_by_id",group_field:"OrderId"}`. Укажи техническое имя столбца. Столбец может содержать строковый или целочисленный ID, например `ORD-A` или `42`. Сначала собери смежные строки с одинаковым ID. В запрос попадут элементы, предусмотренные схемой операции.
- `output_fields` и `fault_fields` выбирают листья ответа и fault через пути с `>` между сегментами. Используй уникальный путь, например `ListCountriesResponse>Countries>Country>Code` и `Fault>faultstring`. Порядок на выходе определяет мастер. `fault_fields:[]` очищает выбор. `mappings:[]`.
- `headers:[{name,value}]` задаёт пользовательские HTTP-заголовки литералами. Пустой список очищает их. `request.timezone` принимает `omit`, `omit_date` или `always` и относится к сериализации запроса.

С `finish:"execute"` прочитай `read.ports:[0,1,2]`. Порт 0 содержит данные, порт 1 WSDL fault, порт 2 диагностику. `ErrorCode` отражает состояние запроса, даже если операция узла завершилась. Соотнеси строки по `RequestID` или полю группировки. Для передачи в другой узел укажи нужный номер в `inputs[].output`. Для повторного Execute сохранённых настроек используй тот же NodeRef, `parameters:{}`, `inputs:[]` и `mappings:[]`. Save пакета выполняется отдельно, когда запрошен.

Метка подключения — `connection.label:{mode:"custom",text}` или `{mode:"automatic"}`. Метка узла — `target.label`. `connection.comment` и `soap.comment` очищаются пустой строкой. `soap.log_row_count:true` включает счётчик строк в журнале активации.

<!-- /mode -->

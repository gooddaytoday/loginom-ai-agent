# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
## `operation`

Для вызова операции WSDL выбери `integration.soap_request` и создай или переиспользуй нативное подключение «SOAP-сервис» в `dock_node_apply`. Прочитай карточку типа через `dock_action_describe`. Укажи `mode:"operation"`, `parameters.soap.connection:{name,wsdl_url}` и `parameters.soap.operation:{service,port,binding,name}`. Нужны точные имена SOAP 1.1 из WSDL. Для нового подключения требуется HTTPS URL. Существующее имя можно использовать с тем же WSDL. Применяется проверка сертификата.

- Вызов без таблицы: `inputs:[]`, `request:{kind:"no_input"}`, `input_mapping:[]`. Операция должна допускать вызов без параметров.
- Вызов на каждую строку: подключи таблицу к `inputs[].input:0`, установи `request:{kind:"per_row"}`. `input_mapping:[{path,field}]` связывает лист WSDL с точным техническим именем столбца.
- Группы: `request:{kind:"group_by_id",group_field:"OrderId"}`. Укажи техническое имя столбца. Столбец может содержать строковый или целочисленный ID, например `ORD-A` или `42`. Сначала собери смежные строки с одинаковым ID. В запрос попадут элементы, предусмотренные схемой операции.
- `output_fields` и `fault_fields` выбирают листья ответа и fault через пути с `>` между сегментами. Используй уникальный путь, например `ListCountriesResponse>Countries>Country>Code` и `Fault>faultstring`. Порядок на выходе определяет мастер. `fault_fields:[]` очищает выбор. `mappings:[]`.
- `headers:[{name,value}]` задаёт пользовательские HTTP-заголовки литералами. Пустой список очищает их. `request.timezone` принимает `omit`, `omit_date` или `always` и относится к сериализации запроса.

С `finish:"execute"` прочитай `read.ports:[0,1,2]`. Порт 0 содержит данные, порт 1 WSDL fault, порт 2 диагностику. `ErrorCode` отражает состояние запроса, даже если операция узла завершилась. Соотнеси строки по `RequestID` или полю группировки. Для передачи в другой узел укажи нужный номер в `inputs[].output`. Для повторного Execute сохранённых настроек используй тот же NodeRef, `parameters:{}`, `inputs:[]` и `mappings:[]`. Save пакета выполняется отдельно, когда запрошен.

`parameters.soap.response` задаёт правила разбора SOAP XML. Для `label_separator` включи `composite_labels`.

`parameters.soap.diagnostics` задаёт колонки порта 2, общий тайм-аут и отладку. Для имитации передай `simulation:{mode:"file",file_path:"…"}` с серверным путём SOAP XML. `request_dump` требует существующую папку. Пропущенные поля сохраняются.

Резервный WSDL, XSLT и учётные данные относятся к этапу 3.

<!-- /mode -->

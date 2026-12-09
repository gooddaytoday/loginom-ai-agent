# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
## `operation`

В `dock_node_apply` укажи `mode:"operation"` и `parameters.soap` по карточке типа. Ошибку libxml2 3004 мастера сообщи текстом.

`connection.name` находит подключение в модуле и задаёт метку нового; при повторном использовании бери имя из readback. Новому укажи `wsdl:{kind:"url",url}` (HTTP(S)) или `{kind:"file",source}`; прежнее `wsdl_url` — только HTTPS. Файл: `source:{kind:"storage",server_source_ref}` из `dock_storage_list` или `{kind:"verified_delivery",artifact_id,upload_operation_id}`. `reserve_wsdl:{mode:"on",source}` — тот же вид источника, `wsdl_xslt:{mode:"on",source}` — XSL/XSLT с `kind:"file"`, `{mode:"off"}` выключает.

Доступ: `wsdl_auth` — загрузка WSDL, `operation_auth` — каждый вызов, `{mode:"same_as_wsdl"}` — вызов с доступом WSDL. `username_password` (Basic или Digest по ответу сервера) и `basic` (сразу Basic): `username`, пароль в `secret`; `oauth_token`: токен в `secret`; `client_certificate_files`: `certificate`, `key` — `server_source_ref`, пароль ключа в `secret`, если есть. `secret` не возвращается: при изменении доступа передай снова. Без объекта доступа настройка сохраняется. `verify_server_certificate:false` и `connect_timeout_ms` — только по просьбе пользователя. Успешная загрузка WSDL не доказывает доступ к вызову: проверь порт 2.

- Без таблицы: `inputs:[]`, `request:{kind:"no_input"}`, `input_mapping:[]`; операция должна допускать вызов без параметров.
- На каждую строку: таблица в `inputs[].input:0`, `request:{kind:"per_row"}`, `input_mapping:[{path,field}]` — лист WSDL и точное техническое имя столбца.
- Группы: `request:{kind:"group_by_id",group_field:"ID"}`, целочисленный ID, равные ID подряд.
- `output_fields`/`fault_fields` — пути листьев с `>`, например `ListCountriesResponse>Countries>Country>Code`, `Fault>faultstring`; порядок задаёт мастер. `mappings:[]`.

С `finish:"execute"` прочитай `read.ports:[0,1,2]`: 0 — данные, 1 — WSDL fault, 2 — диагностика. `ErrorCode` отражает состояние запроса, даже если операция узла завершилась. Соотнеси строки по `RequestID` или полю группировки. Для передачи в другой узел укажи номер в `inputs[].output`. Повторный Execute сохранённых настроек: тот же NodeRef, `parameters:{}`, `inputs:[]`, `mappings:[]`. Save пакета — отдельно, когда запрошен.

Метка подключения — `connection.label:{mode:"custom",text}` или `{mode:"automatic"}`, метка узла — `target.label`. `connection.comment` очищается пустой строкой.

<!-- /mode -->

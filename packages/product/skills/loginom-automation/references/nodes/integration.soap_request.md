# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
## `operation`

В `dock_node_apply` укажи `mode:"operation"` и заполни `parameters.soap` по карточке типа. Если мастер Loginom вернёт libxml2 3004, сообщи его текст.

`connection.name` находит подключение в модуле и по умолчанию задаёт метку нового. При повторном использовании бери имя из readback. Для URL выбери `wsdl:{kind:"url",url}` (HTTP(S)). Для файла WSDL выбери `wsdl:{kind:"file",source}` и пропусти `wsdl_url`. Для `source` возьми `{kind:"storage",server_source_ref}` из `dock_storage_list` или `{kind:"verified_delivery",artifact_id,upload_operation_id}` из подтверждённой доставки.

`reserve_wsdl:{mode:"on",source}` принимает тот же вид источника, что и `wsdl`. `wsdl_xslt:{mode:"on",source}` принимает проверенный XSL/XSLT с `kind:"file"`. `{mode:"off"}` выключает соответствующую настройку.

`wsdl_auth` — загрузка WSDL, `operation_auth` — вызовы или `{mode:"same_as_wsdl"}`. `username_password` (Basic/Digest) и `basic` (сразу): `username`, пароль в `secret`; `oauth_token`: токен в `secret`; `client_certificate_files`: `certificate_path`, `key_path`, пароль ключа в `secret`. `secret` только на запись. Без объекта — без изменений. `verify_server_certificate:false` и `connect_timeout_ms` — по просьбе. Отказ вызова — порт 2.

- Вызов без таблицы: `inputs:[]`, `request:{kind:"no_input"}`, `input_mapping:[]`. Операция должна допускать вызов без параметров.
- Вызов на каждую строку: подключи таблицу к `inputs[].input:0`, установи `request:{kind:"per_row"}`.
- Группы: `request:{kind:"group_by_id",group_field:"OrderId"}`, строковый или целочисленный ID, например `ORD-A`.
- `output_fields` и `fault_fields` выбирают листья ответа и fault через пути с `>` между сегментами. Порядок на выходе определяет мастер. `mappings:[]`.

С `finish:"execute"` прочитай `read.ports:[0,1,2]`. Порт 0 содержит данные, порт 1 WSDL fault, порт 2 диагностику. `ErrorCode` отражает состояние запроса, даже если операция узла завершилась. Соотнеси строки по `RequestID` или полю группировки. Для передачи в другой узел укажи нужный номер в `inputs[].output`. Для повторного Execute сохранённых настроек используй тот же NodeRef, `parameters:{}`, `inputs:[]` и `mappings:[]`. Save пакета выполняется отдельно, когда запрошен.

Метка подключения — `connection.label:{mode:"custom",text}` или `{mode:"automatic"}`. Метка узла — `target.label`, без «пароль»/«токен». `connection.comment` очищается пустой строкой.

<!-- /mode -->

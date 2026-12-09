# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
`dock_node_apply`: `mode:"operation"`, `parameters.soap`, `mappings:[]`.

`connection.wsdl` принимает URL HTTP(S) или файл. `reserve_wsdl` принимает URL или файл, `wsdl_xslt` — файл стилей. `mode:"on"` требует `source`, `"off"` отключает опцию без источника. Для файлов нужна проверенная ссылка. Выбирай подключение по текущему `connection.name`. Другой основной WSDL требует отдельного подключения. `connection.label` задаёт авто- или свою метку. Новое имя бери из readback. `connection.comment:""` очищает комментарий.

Для `operation` используй точные имена WSDL и SOAP 1.1. SOAP 1.2 в Loginom 7.4.2 — libxml2 3004. Для `no_input` передай `inputs:[]` и `input_mapping:[]`. Для `per_row` и `group_by_id` подключи таблицу на вход 0. Для группы нужны String/Integer ID и смежные строки, например `ORD-A`.

Листья WSDL указывай через `>`. Индекс повторяемого X — лист `Индекс_(X)` у родителя X. `label_separator` требует включённых составных меток.

`produce_error_descriptions` по умолчанию вкл. Передавай `false` только по просьбе убрать ErrorDesc. `produce_raw_output:true` — только по явной просьбе о сыром ответе/XML (по умолчанию выкл.). Для `request_dump.directory_path` укажи путь внутри каталога экспорта без конечного `/`.

`finish:"execute"`, `read.ports:[0,1,2]` — данные, fault, диагностика. Передавай нужный порт дальше через `inputs[].output`. Execute сохранённого узла — тот же NodeRef, `parameters:{}` и `inputs:[]`.
<!-- /mode -->

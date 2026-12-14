# SOAP-запрос · `integration.soap_request`

<!-- mode: operation -->
`mode:"operation"`, `parameters.soap`, `mappings:[]`.

`wsdl` и `reserve_wsdl`: HTTP(S)/файл. `wsdl_xslt`: файл. `on` требует `source`, `off` выключает. Файл требует проверенную ссылку. Текущее подключение — `connection.name` из readback. Иной WSDL требует нового подключения. `connection.label` задаёт метку, `connection.comment:""` очищает комментарий. Метка узла — `target.label`.

`wsdl_auth` для WSDL, `operation_auth` для вызовов (или `same_as_wsdl`). Пароль/токен/пароль ключа — `secret`, только на запись. `verify_server_certificate:false` — по просьбе.

`binding` — под портом. Опусти при одном SOAP 1.1. SOAP 1.2 на 7.4.2 — libxml2 3004. `no_input` — пустые `inputs` и `input_mapping`. Для групп нужны String/Integer ID и смежные строки (например, `A`). Выбирай листья путями через `>`. Индекс повторяемого X — лист `Индекс_(X)` у родителя X. `label_separator` требует составных меток. `composite_labels:false` — только по просьбе о простых метках.

ErrorDesc по умолчанию вкл., `produce_error_descriptions:false` только по просьбе убрать его. `produce_raw_output:true` — только по явной просьбе о сыром ответе/XML (по умолчанию выкл.). `request_dump` пишет в каталог экспорта.

`finish:"execute"`, `read.ports:[0,1,2]` — данные, fault и диагностика. Передавай порт через `inputs[].output`. Повторный Execute — тот же NodeRef, `parameters:{}` и `inputs:[]`.

Если поле ответа — строка с XML внутри (`xsd:string`), разбирай его Калькулятором по тексту: `RegExMatch`, `RegExMatchCount`, `RegExMatchedSubExp`, `RegExReplaceAll`, `Find`. «Разбор XML» и XSD для этого не нужны. Признаки, итог, причины и непроверенное считай формулами того же Калькулятора. Доводи расчёт до итога по каждой строке: каждое правило пользователя — свой признак, итог — по порядку правил. Проверку, которой нет в ответе сервиса, впиши в поле непроверенного и учти по правилам пользователя; не останавливайся из-за неё.
<!-- /mode -->

# Создание переменной пакета

На странице «Пакет → Переменные» используй `loginom_dock_package_variable_create`.
Возьми `document_id` из текущей подготовки нужного пакета. Если этот пакет уже
подготовлен в текущем сеансе (в том числе когда открыта вкладка «Переменные»),
передай существующий `document_id` напрямую и не вызывай `loginom_dock_prepare`
повторно. Для нового черновика используй `loginom_dock_prepare` с
`intent:"new_draft"`. Для выбранного сохранённого пакета используй его
подготовку с `intent:"open_package"` и его точным `package_path`. Требуется
право записи.

Передай стабильный `operation_id`, точное `name` и `type` из списка
`boolean`, `datetime`, `float`, `integer`, `string`, `variant`.
Оставь `value` незаданным для NULL любого типа. Значения `false`, `0` и
`""` передавай явно. Для `integer` за пределами безопасного диапазона JSON
передавай точную десятичную строку. Для `datetime` передавай местное время
`YYYY-MM-DDTHH:mm:ss` с необязательными миллисекундами и без часового пояса.
Для `variant` передавай значение как объект, например
`{"type":"boolean","value":false}`. Studio может классифицировать вещественное
число без дробной части как целое значение Variant.

Для строковой AreaTag передай `name:"AreaTag", type:"string"`.
Для целой Count со значением 7 передай `name:"Count", type:"integer", value:7`.

Сообщи о создании после `SUCCEEDED`. Инструмент заново читает таблицу пакета
после добавления. При `AMBIGUOUS` вызови `loginom_dock_operation_inspect` с
тем же `operation_id`. Если inspect предлагает `accept_observed_state`,
вызови `loginom_dock_workspace_observe` на той же вкладке «Переменные».
Передай исходный `operation_id`, полученный `observation_id` и новый
`recovery_operation_id` в `loginom_dock_operation_recover` со стратегией
`accept_observed_state`. Recover только читает таблицу. Следующее изменение
выполняй после подтверждения. Сохраняй пакет только по отдельной просьбе
пользователя.

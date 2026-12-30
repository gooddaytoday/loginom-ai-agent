Открой существующий пакет `/qa_designer/packages/warehouse_smoke.lgp` и подготовь его корневой сценарий к работе. Используй `dock_connection_warehouse` с идентификаторами подготовленного документа и сценария и новым `operation_id` для каждого вызова.

1. Вызови `action: "create"` без селектора. Передай `settings: { "connection_string": "dw-smoke.invalid/3050:/data/warehouse_smoke.fdb", "label_mode": "custom", "title": "Контрольное хранилище", "login": "", "login_prompt": true, "character_set": "UTF8", "quote_names": true }`.
2. Вызови `action: "read"` по возвращённому `connection_id` с `include_properties: true` и `connection_dialog: { "action": "inspect" }`. Проверь настройки, свойства и разобранные поля диалога адреса.
3. Вызови `action: "cancel"` по тому же `connection_id` с `settings: { "comment": "discard-smoke" }` и `verify_stay_open: true`. Подтверди `stayed_open: true` и равенство настроек прочитанным на шаге 2.

Верни один JSON-объект с полями `connection_id`, `provider`, `active`, `title`, `connection_string`, `login_prompt`, `character_set`, `quote_names`, `stayed_open`. Выполни три шага только в памяти. Не передавай `auth` или `prompt_auth`, не выполняй сетевых проверок, `test`, `connect`, `update`, `disconnect`, Save или Save As.

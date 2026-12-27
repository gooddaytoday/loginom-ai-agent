# S01 · Управление модулями, ссылками и свойствами пакета

Проверяет сценарий без сохранения изменений (`Save=0`):

1. Открытие `/qa_designer/packages/base_mod.lgp`.
2. Переименование модуля расчёта в «Выручка».
3. Перевод модуля во внутренний режим видимости (`internal`).
4. Добавление ссылки на `/qa_designer/packages/shared_lib.lgp`.
5. Чтение свойств пакета.

## Независимая проверка (`oracle.py`)

- `exit_code == 0` и отсутствие ошибок провайдера (особенно HTTP 400 на схеме `oneOf`).
- Квитанции `module_rename`, `module_set_visibility`, `reference_add`, `package_properties_read` со статусом `SUCCEEDED`.
- Подтверждение записи сессии в архивной SQLite БД попытки.
- `save_count == 0` и неизменность SHA-256 `base_mod.lgp` и `shared_lib.lgp` в `stand-inspect.json`.
- Отсутствие утечек секретов в событиях и stderr.

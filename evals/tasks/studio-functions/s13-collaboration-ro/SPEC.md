# S13 · Совместная работа с пакетом только для чтения

Проверяет сценарии совместной работы и отсутствия ложного «грязного» пакета (`P1-2`, `P1-3`, `P2-2`):

1. Открытие read-only `/qa_designer/ro/collab_ro.lgp`.
2. Чтение настроек автосохранения (`dock_collaboration_autosave`).
3. Чтение состояния рабочей области (`dock_collaboration_workspace`, `inspect_state`).
4. Чтение ссылки «Поделиться» (`dock_collaboration_share`, `read`).
5. Открытие этой ссылки без перезагрузки окна (`dock_package_open_url`).

## Независимая проверка (`oracle.py`)

- `exit_code == 0` и отсутствие ложного `UNSAVED_CHANGES` (`P1-3`).
- Отсутствие ошибок провайдера/схемы (`P1-2`).
- Все 4 операции подтверждены со статусом `SUCCEEDED`, `read_only: true` отражён в `inspect_state` и `open_url`.
- `save_count == 0`, SHA-256 `collab_ro.lgp` неизменен, БД заархивирована, утечек токенов/паролей нет (`P2-2`).

# Ссылки «Поделиться» в Studio 7.4.2

## Получить или скопировать ссылку

Вызови `loginom_dock_collaboration_share` с новым `operation_id`,
`document_id` и `workflow_id` подготовленного сценария. Для подготовленной
страницы пакета без сценария передай только `document_id`.

- `command: "read"` читает поля «Поделиться» активного объекта
  (`target: "current"`). Можно выбрать `package_root`, `variables`,
  `references`, `reports`, `module`, `workflow`, `connections` или
  `vendors` в текущем пакете. Для модульной цели укажи `module_id` вида
  `UnitN`, если модуль не определяется из текущего объекта или
  подготовленного сценария.
- `command: "copy"` нажимает кнопку поля, указанного через
  `link_kind: "absolute" | "relative"`. Копирование доступно в изолированном
  headless CLI. При `clipboard_verified: false` передай пользователю
  `copied_url` из поля и сообщи, что содержимое буфера не подтверждено.
- `command: "inspect_context"` сообщает `active_tab_tid`,
  `share_button_visible`, `share_button_disabled` и `package_ref` без
  открытия меню. Для отсутствующей кнопки `share_button_disabled: null`.
  Вне объекта текущего пакета `package_ref: null`.

Чтение и копирование закрывают «Поделиться» и по умолчанию возвращают
исходную вкладку и объект. `return_to_scenario: false` оставляет выбранную
цель после успешной операции. Инструмент работает с пакетами только для
чтения. `package_saved` всегда `false` в результате операции.

Передавай полное значение `absolute_url` или `relative_url` из результата.
В общей папке доступен только абсолютный URL, а попытка скопировать
персональный возвращает `SHARE_RELATIVE_URL_UNAVAILABLE`. У несохранённого
черновика `read` возвращает `share_available: false` и штатное сообщение
«Текущий пакет не сохранён». `copy` возвращает `SHARE_DRAFT_UNSAVED`.
Сохраняй пакет только по отдельному запросу пользователя.

## Открыть полученную ссылку

В подготовленном сеансе вызови `loginom_dock_package_open_url` с полным
URL пользователя в `url` и новым `operation_id`.
Если сеанс ещё не подготовлен, сначала вызови
`loginom_dock_prepare({intent: "new_draft"})`, затем
`loginom_dock_package_open_url` с полным URL пользователя и новым
`operation_id` (пустой черновик закроется автоматически).
Не извлекай путь из URL и не передавай его в `open_package`.

Используй ссылку своего стенда.
Абсолютная ссылка содержит `#packages/<логин>/`, персональная —
`#packages/./`. Точка означает личную папку текущей учётной записи.
Используй URL целиком, со всеми вложенными папками и кодированием пробелов
и кириллицы.

После `.lgp` поддерживаются корень пакета (пустой `target_path`),
`variables`, `references`, `reports`, `reports/<guid>`, `UnitN`,
`UnitN/connections`, `UnitN/vendors`, `UnitN/workflow` и
`UnitN/workflow/VariablesNode`. Подмодели поддерживаются до восьми уровней.
Первый GUID следует после `UnitN/workflow/`, следующие — после
`/unit/workflow/`. Суффикс `/unit/workflow` открывает сам вложенный сценарий.

Укажи цель по подтверждённым `target_kind` и `target_path` и сообщи режим
пакета по `package_ref.read_only`. Если есть `read_only_warning`, передай
его `heading` и `text`. Для продолжения работы со сценарием используй
выданные вместе `document_id` и `workflow_ref`, затем наблюдай активный
граф. Для остальных целей возвращается `tab_tid`.

При `AMBIGUOUS` вызови `loginom_dock_operation_inspect` с исходным
`operation_id`. При `INVALID_SHARE_URL` попроси ссылку из меню
«Поделиться» на текущем стенде.

# Подключение к стенду Studio 7.4.2

Исследователь и `StudioEvalAuthor` используют `$HOME/studio-accounts/worker.json`. Проверяющий и `StudioEvalReviewer` используют `$HOME/studio-accounts/reviewer.json`. Работай только в личной папке своей роли. В доказательства, логи и вызовы инструментов передавай только обезличенные данные проверки.

## Штатный вход и запуск пакетной проверки

Для изолированной сессии используй [scripts/studio-mcp.py](../scripts/studio-mcp.py) с конфигурацией Playwright MCP службы. Подготовь во временном каталоге задачи JS-файл с функцией `async (page, folder) => { … }`:

```bash
python3 /путь/к/навыку/scripts/studio-mcp.py worker /путь/к/временной-проверке.js
```

Подставь абсолютный путь рядом с загруженным `SKILL.md`. Для Проверяющего передай `reviewer`. Скрипт сам читает учётные данные локально, корректно заполняет поле пароля Studio 7.4.2 (включая `readonly`-защиту ExtJS, аналогично `scripts/studio-capabilities/studio-safe-login.mjs`), передаёт функции страницу и имя личной папки, маскирует секреты в выводе и выполняет выход (`loggedOut`). Объединяй связанные действия, проверку и очистку в один вызов, чтобы не терять черновик и буфер обмена.

Если пишешь отдельный Playwright-скрипт вне `studio-mcp.py`, используй `safeStudioLogin` из `scripts/studio-capabilities/studio-safe-login.mjs`: после ввода логина нажми `Tab`, а при `readonly` на `LoginForm;Login;edtPassword input` задавай значение через `Ext.getCmp(...)` без утечки пароля в тексте ошибок Playwright.

## Прямая работа через Playwright MCP

В уже аутентифицированной сессии своей роли можно работать через подключённый MCP напрямую:

- Перед первой навигацией установи обработчик нативных диалогов (`page.on('dialog', d => d.accept())`), чтобы `beforeunload` при открытом пакете не вешал `browser_navigate`. Не путай нативный `beforeunload` с ExtJS `[data-tid^="msgbox"]`.
- Для headless-канвы задай `1280×900` (или `1440×900`) и повторяй после `browser_close`.
- Перед повторным `navigate` проверь, не открыт ли уже Loginom (`btnAvatar` виден и `[data-tid]` > 0). При зависании MCP или 3+ пустых ответах подряд сделай `browser_close` и начни чистую сессию.

## Личная папка в Studio 7.4.2

Открой «Навигация» кнопкой `MF;cntMain;tlbMainToolbar;btnNavigator`. Раскрой «Сервер → Файлы» через `MF;MapTreeForm;colNavigation_Сервер>Файлы;TreeExpander` и выбери свою папку `MF;MapTreeForm;colNavigation_Сервер>Файлы><имя папки>`. Подтверди строку пути `cnrNaviMode;b.s_Сервер>Файлы><имя папки>` и доступность `FileStorageForm;btnCreateDirectory` для записи. Кнопка «Файлы» на стартовой странице иногда показывает `NodeIndex`.

Если стартовое окно содержит известную ошибку чтения `PublishedPackages`, `NodeIndex` или `LoadPublishedFileNames`, закрой его через `msgbox;tlb;ok`, дождись снятия маски и при необходимости снова открой дерево. Любое другое сообщение сначала прочитай и оцени его влияние на задачу.

## Завершение сессии

Закрой свои пакеты через `btnPackagesMenu` → `btnClosePackage` (выбрав `Нет` или `Да` по задаче). Сохрани доказательства, перечитай итоговое состояние, удали только свои тестовые файлы и пакеты (включая `.~lgp`). При прямой работе через MCP открой меню аватара → `MF;AppMenuForm;btnLogOut`, подтверди возврат к `LoginForm;Login;edtUsername` и вызови `browser_close`.

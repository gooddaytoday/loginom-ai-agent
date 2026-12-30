`preview_structured_smoke.lgp` собран из двух пакетов Loginom 7.4.2 на базе `1d3c348175`.

- `docs/testing/loginom-ai-agent/bughunt-2026-11/cases/bh-c07/data/source-ready.lgp` даёт нативную структуру архива, модуль и узел JavaScript «Готовый источник». Узел формирует три строки из литералов, без входного источника.
- `evals/tasks/studio-functions/s02-variables/fixtures/vars_demo.lgp` даёт `Variables.xml` с переменными пакета `Region` и `TaxRate`.

В копии `source-ready.lgp` заменены только `Variables.xml`, имя и GUID пакета в `PackageInfo.xml`. Файлы модуля и индекс архива сохранены побайтно.

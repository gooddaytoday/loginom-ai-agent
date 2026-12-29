# Матрица зависимостей и параллельных батчей Волны 1 (`studio-capabilities`)

Опора: `docs/studio-capabilities/plan.md` на срезе `8891633c14` (где `VAR-05` `#1994`, `SCN-03` `#1945`, `SCN-07` `#1997` и `SCN-05` `#1995` уже влиты и приняты).

## Классы допуска (Вариант A)

- **Аддитивная:** только новые файлы `studio-ops/*` + аддитивная запись в доменную пару `studio-ops/registry-<domain>.mjs` и `registry-<domain>.manifest.json` (плюс маршрут в `references/studio/index-<domain>.md`; корень `registry.mjs` и `core-reserved-identities.json` не трогать) — допуск владельца не нужен. `index-*.md` не попадает в `is_doc` (строгий `else:` при rebase).
- **Пакетный (Вариант A):** правка существующих файлов `main-chat-approval` — одно общее одобрение владельца на всю пачку/волну.
- **По-PR (`owner-approval-always`):** код подключений/учётных данных или скрипты ворот — обязательный стоп-кран на каждый PR отдельно.

## Карточки Волны 1

| Батч | Карточка | Map IDs | Зависит от | Ключевые файлы (проверка конфликтов) | Допуск |
| --- | --- | --- | --- | --- | --- |
| **0 (Фундамент)** | `W1-01` | `SCN-06`, `SCN-25` | — | `bridge.mjs`, `node-api.mjs`, `executor.mjs`, `node-apply.mjs`, `text-export-output.mjs` | Пакетный (A) |
| **0 (Фундамент)** | `W1-02` | `SYS-01`, `PKG-03` | `W1-01` (`bridge.mjs`) | `bridge.mjs`, `package-cleanup.mjs` | Пакетный (A) |
| **0 (Фундамент)** | `W1-03` | Ворота + регламент | — *(параллельно с W1-01/02)* | `required-checks.py`, `merge-gate.py`, `2026-12-02-studio-capabilities.md` | **По-PR (`owner-approval-always`)** |
| **1 (Выполнение + Модули + Визуализаторы)** | `W1-04a` | `SCN-14`, `VIEW-01`, `VIEW-17..20` | `W1-01..03` | `node-read-contract.mjs`, `references/studio/visualizers.md` | Пакетный (A) |
| **1** | `W1-07a` | `MOD-05` (+ закрыть `#1738`) | `W1-01..03` | `studio-ops/module-scenario.mjs`, `references/studio/packages-modules.md` | Пакетный (A) |
| **1** | `W1-10a` | `VIEW-02`, `VIEW-03`, `VIEW-05`, `VIEW-06` | `W1-01..03` | Новый `studio-ops/visualizer-card.mjs`, `references/studio/visualizers.md` *(не параллелить с W1-04a по справке!)* | Аддитивная |
| **2 (Выполнение + Ссылки + Переменные)** | `W1-04b` | `SCN-13`, `SCN-15`, `SCN-35`, `SCN-42`, `SCN-43` | `W1-04a` (`node-read-contract.mjs`) | `node-read-contract.mjs` / новый `studio-ops/scenario-execution.mjs`, `references/studio/scenario-canvas.md` | Пакетный (A) |
| **2** | `W1-07b` | `COL-02`, `COL-03` | `W1-07a` | Новый `studio-ops/package-open-url.mjs`, `references/studio/collaboration.md` | Аддитивная |
| **2** | `W1-08a` | `VAR-02..04` | `W1-01..03` | `node-output-context.mjs`, `crosstable-variables.mjs`, `references/studio/variables.md` | Пакетный (A) |
| **3 (Сценарий + Переменные + Визуализаторы)** | `W1-06a` | `SCN-02` | `W1-04b` *(общая справка `scenario-canvas.md`)* | `studio-ops/scenario-link.mjs`, `references/studio/scenario-canvas.md` | Пакетный (A) |
| **3** | `W1-08b` | `VAR-08`, `VAR-09`, `VAR-14` | `W1-04b` (`node-read-contract.mjs`), `W1-08a` (`variables.md`) | `node-read-contract.mjs`, `references/studio/variables.md` | Пакетный (A) |
| **3** | `W1-10b` | `VIEW-07`, `VIEW-08` | `W1-10a` | Новый адаптер `studio-ops/*`, `references/studio/visualizers.md` | Аддитивная |
| **4 (Сценарий + Переменные + Визуализаторы)** | `W1-05b` | `SCN-08` | `W1-06a` (`scenario-canvas.md`) | Новый `studio-ops/scenario-clipboard.mjs`, `references/studio/scenario-canvas.md` | Аддитивная |
| **4** | `W1-08c` | `VAR-06`, `VAR-07` (+ `\p{L}` фикс `#1994`) | `W1-08b` (`variables.md`) | `studio-ops/package-variable.mjs`, `references/studio/variables.md` | Пакетный (A) |
| **4** | `W1-10c` | `VIEW-09` | `W1-10b` (`visualizers.md`) | Новый адаптер `studio-ops/*`, `references/studio/visualizers.md` | Аддитивная |
| **5 (Сценарий + Переменные + Подключения)** | `W1-06c` | `SCN-29` | `W1-05b` (`scenario-canvas.md`) | Новый `studio-ops/scenario-link-retarget.mjs`, `references/studio/scenario-canvas.md` | Аддитивная |
| **5** | `W1-08d` | `VAR-13`, `VAR-17`, `VAR-19` | `W1-08c` (`variables.md`) | Новые `studio-ops/*`, `references/studio/variables.md` | Аддитивная |
| **5** | `W1-09a` | `CONN-09` | `W1-01..03` | `imports-database-parameters.mjs`, `references/studio/connections.md` | **По-PR (`owner-approval-always`)** |
| **6 (Сценарий + Переменные + Подключения)** | `W1-06d` | `SCN-30`, `SCN-31` | `W1-06c` (`scenario-canvas.md`) | Новый `studio-ops/scenario-ports-order.mjs`, `references/studio/scenario-canvas.md` | Аддитивная |
| **6** | `W1-08e` | `VAR-18` (Clipboard CLI-only) | `W1-08d` (`variables.md`) + допуск Clipboard | Новый `studio-ops/variables-copy.mjs`, `references/studio/variables.md` | Пакетный (A) + допуск Clipboard |
| **6** | `W1-09b` | `CONN-01..03`, `CONN-05`, `CONN-08` | `W1-09a` (`connections.md`) | Новый `studio-ops/connection-card.mjs`, `references/studio/connections.md` | **По-PR (`owner-approval-always`)** |
| **7 (Сценарий + Подключения)** | `W1-06e` | `SCN-04`, `SCN-27` | `W1-06d` (`scenario-canvas.md`), `W1-06a` | Новые `studio-ops/*`, `references/studio/scenario-canvas.md` | Аддитивная |
| **7** | `W1-09c` | `CONN-10`, `CONN-11` | `W1-09b` | Новые адаптеры `studio-ops/*`, `references/studio/connections.md` | **По-PR (`owner-approval-always`)** |
| **8 (Подмодели — последовательно по `scenario-canvas.md`)** | `W1-11a` | `SCN-33`, `SCN-09`, `SCN-10`, `SCN-34` | `W1-04b`, `W1-06e` | `workspace.mjs`, новые `studio-ops/*`, `references/studio/scenario-canvas.md` | Пакетный (A) |
| **9** | `W1-11b` | `SCN-40`, `SCN-41` | `W1-11a` | Новые `studio-ops/*`, `references/studio/scenario-canvas.md` | Аддитивная |
| **10** | `W1-11c` | `SCN-36..39` | `W1-11b` | Новые `studio-ops/*`, `references/studio/scenario-canvas.md` | Аддитивная |

## Правило набора параллельной пачки

Выбирай до 3 карточек из **разных** областей (например, 1 из `scenario-canvas` + 1 из `variables` + 1 из `visualizers`/`connections`/`packages-modules`), чтобы их `Ключевые файлы` и справочники `references/studio/<area>.md` не пересекались. Слияние готовых PR из одной пачки всегда делай по очереди, проверяя `packages/product` `bun test` после каждого merge.

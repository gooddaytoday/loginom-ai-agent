# Импорт — Deductor Warehouse

Устойчивый ID: `component.imports.Warehouse`. Slug: `imports-warehouse`. Номер исторического подплана не назначен.

[Подплан](plan.md) · [реестр](../../registry.json).

## Состояние

Этап 0 (`PR #2206`, `0bbbb7e1c6`) и этап 1 + минимальный W1 `DW-CONNECTION` (`PR #2208`, HEAD `9827a628ed`, `MERGE_SHA=db0556f27ca330238b9f7a0cfe3909b13147a047`) реализованы, приняты и влиты в `studio-capabilities`; статус `accepted` (в объёме этапа 1). Зарегистрированный тип и режимы: `imports.warehouse` / `process`, `dimension`. Подтверждено на стенде Studio 7.4.2 + Firebird 2.5.9 (`LAB-8170`, `openai/gpt-6.1-terra/high`): 60/60 PASS по всем 10 `explicit_cases` (включая `imports-warehouse` 6/6 PASS с `--cold` у worker и reviewer) и Studio QA Контуры A+B+`LGP_UNCHANGED` PASS (`LAB-8516`). Этап 2 (фильтры, переменные, MS SQL / Oracle) остаётся на отдельное назначение.

Внешняя среда: готовый Deductor Warehouse на Firebird с Product(Group) и Sales, DW-драйвер сервера Loginom, read-only роль и независимый SQL/DW-клиент; этап 2 — отдельные MS SQL/Oracle профили с версиями и драйверами. Если среда/компонент недоступны — Blocked, документальное покрытие сохраняется.

## Планируемый объём по этапам

- Этап 1 — Один процесс/измерение DW на Firebird, упорядоченные элементы и пять агрегаций фактов; независимый набор исключает зависимость от нового exports-warehouse.
- Этап 2 — r03, r04: фильтрация без вывода поля, списки/переменные и три DW-провайдера; начальная квалификация Firebird не доказывает MS SQL/Oracle.

Файловые/внешние/переменные результаты требуют соответствующего независимого аудита; существующий cold-check покрывает только табличные выходы. CLI, UI, E2E и модельная приёмка при переработке документации не запускались.

## Источники

- [Deductor Warehouse](https://help.loginom.ru/userguide/integration/import/warehouse.html), Help 7.4, сверено 2026-10-05.
- [Подключения](https://help.loginom.ru/userguide/integration/connections/), Help 7.4, сверено 2026-10-05.
- Runtime `loginom@dada8010e`: [контракты](../../../../packages/loginom-runtime/client/lib/node-contracts.mjs), [диспетчер](../../../../packages/loginom-runtime/client/lib/node-support.mjs).
- E2E `e2e-tests@486caef44:bg/labels.ts:73-74 — метка DW импорта; ожидания агрегаций задаются по fixture, не результатам другого узла` — источники требований, не текущая приёмка.

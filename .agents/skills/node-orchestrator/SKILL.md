---
name: node-orchestrator
description: "Orchestrates Loginom node handler deliveries (1 node stage = 1 PR) into studio-capabilities with Stage-0 frozen oracles, dual gpt-6.1-terra/high live acceptance, DW-WRITE-AUDIT verification, SKILL.md freeze coordination, and post-merge registry.json PRs."
---

# Оркестратор узлов Loginom v2

Этот навык задаёт короткую дельту поверх [studio-orchestrator](../studio-orchestrator/SKILL.md). Общие правила Paseo, Multica, `/kit:fleet`, `/kit:runner-auth`, ревью кода, `pr-reviews.py inspect`, detached worktree и единого `Merge Marshal` не дублируются — применяй их из `studio-orchestrator`.

## 1. Маршрутизация и границы

1. **Подключения в `packages/loginom-runtime/client/lib/studio-ops/`** (включая `Deductor Warehouse [Firebird]`) ведёт `/studio-orchestrator` с картой компонента и Контурами A/B, а не этот навык.
2. **Общие контракты (`DW-CONNECTION`, `DW-WRITE-AUDIT`)** идут отдельным PR до зависящих от них узлов.
3. **Разделение ролей:** `Разработчик узлов v2` не меняет `DW-WRITE-AUDIT` в одном PR с `exports-warehouse`. `Проверяющий узлов v2` код не меняет, работает под отдельным аккаунтом (`reviewer.json`) и запускает оснастку из базовой ветки `origin/studio-capabilities`.
4. **Не используй `required-checks.py verify` как ворота:** команда возвращает `0` даже при `FAIL` и `NOT_RUN`.
5. **Окно ресурсов:** подбирай раннеры и профили строго по правилам `/kit:fleet` и активному расписанию CTO (не дублируй внутренние имена хостов здесь). Чистая сборка CLI выполняется на выделенном сборочном хосте.

## 2. Конвейер одной карточки узла

1. **Этап 0 (заморозка до кода обработчика):** разведка `discovery.md`, фикстуры `data/`, независимый `oracle.py --check` и `expected.json` (для экспорта — с явной политикой дубликатов `A,15; A,5` и блоком `external_effects`). Зафиксируй этап 0 до реализации обработчика.
2. **Этап 1 (реализация и бюджеты):** обработчик, тесты, справочник `packages/product/skills/loginom-automation/references/nodes/<type>.md`, адресный `required-checks.py list`. Проверь бюджеты:
   - `packages/loginom-runtime/client/test/model-schema-budget.test.mjs` (`dock_node_apply <= 20 000 Б`, карточка узла `<= 12 000 Б`, исключения для JavaScript нет).
   - `cd packages/product && bun test` (справочник узла `<= 6 000 Б`).
3. **Два независимых код-ревью, CI и одобрения:** `Ревьюер кода Codex` + `Ревьюер кода Cursor` (либо `Ревьюер кода Gemini` при подтверждённом исчерпании квоты Cursor), полный CI, `pr-reviews.py inspect --pr <N> --head <SHA> == 0`, чистый `bun run secrets staged`. Для путей `owner-approval-always` (`imports-database-*`, `rest-connection*`, `studio-ops/connection-*`, `*warehouse*`, `required-checks.py`, `merge-gate.py`, `run-check.py`, `cold-check.mjs`, `expected-outputs.mjs`, `dw-firebird-audit.mjs`, замороженные `*expected*.json` и `*oracle*.py` в `docs/node-development/nodes/*/acceptance/` и `scripts/node-acceptance/scenarios/`) обязательно отдельное одобрение владельца (`--approval-url <URL>`). PR, меняющие только тесты оснастки (`scripts/node-acceptance/tests/`), освобождены от 6 живых прогонов. Любая правка `packages/product/skills/loginom-automation/SKILL.md` всегда требует Studio QA (включая сочетание с узловым кодом или тестами).
4. **Чистая сборка CLI:** одна сборка на точный 40-символьный `HEAD` на выделенном сборочном хосте (`--build`, проверка `cli-manifest.json` с `sourceCommit === HEAD` и `sourceDirty === false`, фиксация общего `build_sha256` по всему содержимому манифеста, включая `resources/loginom/bin/node`).
5. **Окно заморозки `SKILL.md`:** перед финальной живой приёмкой на свежей базе запроси у CTO короткое окно заморозки слияний PR, меняющих `packages/product/skills/loginom-automation/SKILL.md`.
6. **Двойная живая приёмка (`openai/gpt-6.1-terra`, `high`):**
   - обе роли запускают `scripts/node-acceptance/run-check.py start` из чистого checkout `origin/studio-capabilities` с `--head <HEAD> --scenarios <imports-warehouse|exports-warehouse> --pair <pair-dir> --model openai/gpt-6.1-terra --variant high --model-timeout 7200 --cold --build <path> --build-sha256 <sha256> --expected-url <stand_url>` и `--role worker` / `--role reviewer` на разных аккаунтах. Повторы одного сценария делаются тремя отдельными запусками (`3` отдельных `results.json` на роль, без копий и дублирующихся `started`).
   - модель получает только `task.md` и входы (без `oracle.py`, `expected.json` и истории дефектов). Ошибки модели исправляются в схеме, описаниях или навыке, а не в `task.md`.
   - для `exports-warehouse` и любых узлов внешней записи `run-check.py` требует приватный `external_audit` в `worker.json` / `reviewer.json` (`db_spec` и `db_file` только loopback `18530–18599` `.fdb`, `backup_file` `.fbk`, `user`, `password`, доверенные SQL `query` и накопительный `write_count_query`) и сам выполняет цикл `dw-reset` (`gbak -c -rep`) → `dw-snapshot-before` → `model` → `dw-snapshot-after` → `cold` → `dw-snapshot-after-cold` (`isql`, пароль только в `env`, `external_audit_source == "automated"`, `cold_exports_executed == 0`, `external_write_audit == "PASS"`). Ручной `--external-audit` отключён. Порог — строго **`3/3` PASS** у каждой роли по каждому сценарию. Любая порча данных останавливает пакет до следующего `dw-reset`.
   - для `imports-warehouse` и прочих узлов чтения/преобразования порог — **`>= 2/3` PASS** у каждой роли по каждому сценарию только при разрешённых транзиентных отказах и 0 дефектах данных.
7. **Ворота и `Merge Marshal`:** собери временный `node-evidence.json` (вне Git):
   ```json
   {
     "reviewed_sha": "<40-char HEAD>",
     "cli_build_sha256": "<64-char SHA-256>",
     "external_write": false,
     "required_scenarios": ["<scenario>"],
     "worker_results": ["<worker run 1 results.json>", "<worker run 2 results.json>", "<worker run 3 results.json>"],
     "reviewer_results": ["<reviewer run 1 results.json>", "<reviewer run 2 results.json>", "<reviewer run 3 results.json>"]
   }
   ```
   Запроси слот `Merge Marshal` у CTO. После выдачи слота запускай из свежего detached scratch-worktree:
   `python3 scripts/studio-capabilities/merge-gate.py check-pr --pr <N> --reviewed-sha <HEAD> --require-code-review --review-evidence-file <reviews.txt> --node-evidence-file <node-evidence.json> --qa-evidence-file <qa-evidence.txt> --approval-url <owner-approval-url> --merge` (`--qa-evidence-file` обязателен для смешанных PR и любой правки `SKILL.md`, опусти его только для чисто узлового PR без `SKILL.md`; если пути `owner-approval-always` не затронуты — опусти `--approval-url`).
   **Порядок активации Этапа 1b:** подготовительный PR `nodes-v2-prep` вливается **первым и одним PR** по старым воротам из базовой ветки (с 4 строками Studio QA, `--approval-url` и регистрацией в `LAB-<N>`/`CTO-notes` или `foreign_open_prs`), и только затем вливается `agent-git:studio-nodes-v2`.
8. **Пост-merge обновление реестра:** после слияния узла открой отдельный PR, обновляющий `docs/node-development/registry.json`.
9. **Пост-merge регрессия (не блокирует merge):** изолированные кейсы `evals/` в bubblewrap по навыку `/loginom-node-eval-case`.

## 3. Стоп-краны и цикл 4 + 6

Немедленно останови работу и сообщи CTO через `send_agent_prompt` (`steer`), если обнаружен `DEFECT_DATA_LOSS`, незапрошенный `Save`, любая порча внешней БД, `COLD_EXPORT_REEXECUTED`, `SECRET_IN_RESULT`, отсутствие одобрения `owner-approval-always` или исчерпан лимит 4 самостоятельных циклов (`Ц5–Ц10` разрешает CTO по одному, `Ц11+` — только владелец).

---
name: studio-orchestrator
description: Orchestrates parallel top-level Multica capability cards (1 delivery = 1 PR) for Loginom Studio waves into the studio-capabilities branch. Use when leading a wave of cards from docs/studio-capabilities/plan.md, managing Codex/Cursor code reviews, building and installing clean Linux CLI builds for live Studio 7.4.2 QA, resolving runner/auth blockers with /kit:fleet and /kit:runner-auth, or merging accepted Studio PRs.
---

# Локальный оркестратор волн Loginom Studio

Ведёт несколько верхнеуровневых карточек Multica (`1 поставка = 1 PR`) по [намерению](../../../docs/intent/studio-orchestrator.md) и [плану доработок](../../../docs/studio-capabilities/plan.md) до слияния в `studio-capabilities` с минимальным участием владельца.

Справочник зависимостей и батчей Волны 1: [wave-matrix.md](wave-matrix.md).

## 1. Старт волны (единственная обязательная точка согласования)

1. Синхронизируй ветку и прочитай актуальное состояние:
   - `git fetch origin studio-capabilities` (работай в отдельных scratch-worktree; основной checkout владельца и его неотслеживаемые файлы не трогай).
   - Проверь `docs/intent/studio-orchestrator.md`, `docs/studio-capabilities/plan.md` и `docs/studio-capabilities/index.tsv`.
2. Собери живую картину раннеров и авторизаций:
   - `kit fleet preview --group mine` (детали и `--request` — см. навык `/kit:fleet`).
   - `kit runner-auth list` (детали — см. навык `/kit:runner-auth`).
   - Убедись через `multica`, что автономный Координатор Studio на паузе (wakeup выключен), и проверь активных исполнителей сквада «Функции Loginom Studio».
3. Собери первую/следующую пачку карточек по [wave-matrix.md](wave-matrix.md) и получи от владельца **один пакетный допуск (Вариант A)** на защищённые файлы (`main-chat-approval`) этой пачки. Зафиксируй ссылку на одобрение (комментарий в Multica или запись решения).

## 2. Приоритеты и параллелизм

- **Сначала фундамент:** `W1-01` (убрать императивы Save) → `W1-02` (чистое закрытие CLI) → `W1-03` (ворота под Вариант A и лимит циклов ревью). `W1-03` можно вести параллельно с `W1-01`/`W1-02`, т.к. файлы не пересекаются.
- **Лимит параллельных карточек:** до **2–3 независимых верхнеуровневых карточек** в разработке одновременно (1 карточка = 1 свободный dev-раннер из `kit fleet preview`).
- **Жёсткие запреты параллелизма:**
  1. Не запускать одновременно две карточки, изменяющие один и тот же существующий файл ядра (`bridge.mjs`, `executor.mjs`, `node-read-contract.mjs`, `workspace.mjs`, `node-output-context.mjs`, `crosstable-variables.mjs`, `imports-database-parameters.mjs`).
  2. Не запускать одновременно две карточки, изменяющие один и тот же справочник навыка `packages/product/skills/loginom-automation/references/studio/<area>.md` (конфликт 6 000-байтного бюджета `skill-budget.test.ts`).
  3. Живая QA на одном стенде Studio сериализуется через общий каталог блокировок `run-cli-attempt.sh` (`slot-1`/`slot-2`).
  4. Слияния в `studio-capabilities` и коммиты карты `docs/studio-capabilities/` выполняются строго **последовательно**.

## 3. Конвейер одной карточки (`1 поставка = 1 PR`)

### Шаг 3.1. Постановка и разработка
- Создай атомарную верхнеуровневую карточку в Multica (`--pr-auto-complete off`, без `@`-упоминаний агентов в описании и комментариях!).
- Передай: актуальный базовый SHA `studio-capabilities`, целевую ветку PR `studio-capabilities`, 4 слоя из `plan.md`, список разрешённых файлов и ссылку на пакетный допуск Варианта A (если затронуты файлы `main-chat-approval`).
- Для команд Multica в среде с перехватом TLS выставляй `GODEBUG=tlsmlkem=0`. Ожидай завершения через таймеры (`schedule`), никогда через `sleep` в shell.

### Шаг 3.2. Два параллельных прагматичных ревью (Codex + Cursor) + GitHub CI
- **До старта Codex-ревью** синхронизируй read-only git-зеркало на раннере Codex-ревьюера (`$HOME/.local/share/studio-review/loginom-ai-agent.git`) через `git bundle` / `git fetch`, чтобы и база PR, и голова PR проходили `git cat-file -e`.
- Запусти **одновременно** ревью Codex и ревью Cursor на точный 40-символьный SHA головы PR.
- **Прагматичный порог блокировки:** `FAIL` допускается только за реальный баг Studio 7.4.2, поломку целевого сценария, риск порчи/потери данных, незапрошенный `Save`, уязвимость безопасности, утечку приватных данных в Git или падение CI/типов. Синтетические крайние случаи моков и косметика — non-blocking `NOTE`.
- **Лимит циклов доработки:** максимум **4 цикла доработки** на карточку (решение владельца 2026-12-11). На повторных раундах ревьюится дельта исправлений и отсутствие регресса; тривиальный rebase (`registry.mjs`, `SKILL.md`, справочники без смены логики) не сбрасывает уже пройденный `PASS`. Если после исчерпания 4 циклов доработки карточка не закрыта (или рецензент блокирует только на синтетике/косметике) — эскалируй владельцу вместо бесконечных кругов.
- **Флейки CI:** при падении несвязанного джоба CI (например, таймаут апдейтера) проверь лог, подтверди отсутствие связи с диффом и перезапусти упавшие джобы (`gh run rerun <run_id> --failed`).

### Шаг 3.3. Чистая сборка Linux CLI и санкционированная установка на QA-раннер
1. Подбери онлайн-раннер сборки и QA-раннер через `kit fleet preview`.
2. Собери чистый Linux CLI из точного SHA головы PR в отдельном scratch-worktree на build-раннере (`sourceDirty=false`); проверь `cli-manifest.json` (`sourceCommit === HEAD`, `sourceDirty === false`).
3. Установи сборку в `/opt/runner-tools/<card>-<shortsha>` на QA-раннере через `kit secret-exec` и короткий скрипт `/tmp/install-<card>.sh` (сохраняя права из манифеста и выставляя `root:root 4755` строго на `chrome-sandbox`; не передавай многострочный `bash -c` напрямую через `ssh ... sudo`). Удали `/tmp/install-*.sh` сразу после установки.
4. Проверь smoke-командой `loginom status --format json` (exit 0). Подготовь каталог QA (`$HOME/.local/share/studio-qa/<card>-<shortsha>/`) без устаревших ограничений в `README.md`.

### Шаг 3.4. Независимая живая приёмка в Studio 7.4.2
- Убедись, что слоты блокировок свободны и нет зависших процессов CLI/Chromium.
- Поставь задачу свободному `Проверяющий Studio` с допуском от оркестратора (без ожидания авторских матриц) и объёмом:
  - **3/3 по основному сценарию карточки** (2 черновика + 1 сохранённая личная копия в режиме редактирования с проверкой неизменного SHA-256 `.lgp`, `Wizard = 0`, `Save / Save As = 0`);
  - **1/1 по каждому дополнительному ID/режиму** внутри мульти-ID карточки;
  - обязательная строка `REVIEWED_SHA=<40-char-sha>` в отчёте;
  - безопасный вход в Studio через [studio-safe-login.mjs](../../../scripts/studio-capabilities/studio-safe-login.mjs) (никогда не вызывать голый `locator.fill(password)` без `Tab` и `try/catch`).
- Если живая Studio поймала реальный баг: воспроизведи/диагностируй причину сам, выдай целевой фикс (`RED → GREEN`), прогони дельта-ревью, пересобери CLI и повтори QA — в пределах общего лимита **до 4 циклов доработки** на карточку. Исчерпание 4 циклов доработки по одной карточке — **стоп-кран** с отчётом владельцу.

### Шаг 3.5. Последовательное слияние и обновление карты
1. Убедись, что CI зелёный, оба ревью `PASS` (в рамках правила дельты/тривиального rebase) и живая QA `PASS` на точном SHA. Закрой дочерние задачи ревью и QA как `done`.
2. Влей PR в `studio-capabilities` из чистого scratch-worktree:
   - Штатно: `gh pr merge <N> --merge --match-head-commit <SHA>` (или `merge-gate.py` после `W1-03`).
   - При HTTP 500 от GitHub merge API: локальный `git merge --no-ff <SHA>` в актуальный `origin/studio-capabilities` → `bun run secrets range origin/studio-capabilities HEAD` (два отдельных аргумента!) → `git push origin studio-capabilities` → подтверди `gh pr view <N>` (`state: MERGED`, `mergeCommit.oid`).
3. После слияния проверь релевантные клиентские тесты и `cd packages/product && bun test` (обязательно проверяет 6 000-байтный бюджет справочников; временный симлинк `node_modules` в worktree удали сразу после теста!).
4. Обнови `docs/studio-capabilities/index.tsv` (`Принято`, `sha=<MERGE_SHA>`, `issue_id=<QA_ISSUE>`) и `docs/studio-capabilities/areas/<area>.md`, выполни:
   - `python3 scripts/studio-capabilities/map-tools.py lint docs/studio-capabilities`
   - `bun run secrets staged`
   Закоммить и отправь в `origin/studio-capabilities`.

## 4. Самопочинка раннеров и авторизаций (`/kit:fleet` и `/kit:runner-auth`)

| Сигнал | Действие оркестратора (без беспокойства владельца) | Когда звать владельца |
| --- | --- | --- |
| `ready` / `refresh_required` | Назначать и запускать штатно; клиент сам обновляет access-токен | Никогда (самоисцеляется) |
| `busy` | Подобрать другой свободный профиль/раннер через `kit fleet preview` | Только если все раннеры роли заняты чужими задачами и очередь стоит |
| `offline` / `timeout` | Проверить SSH, статус службы и `disk_probe`; переключить задачу на другой онлайн-раннер | Если упал единственный раннер для этой роли |
| `enrollment_required` | Проверить, есть ли другой совместимый `ready`-профиль на том же или соседнем раннере | Если пригодных профилей нет — 1 запрос на штатный интерактивный enrollment |
| `blocked` / `unverified` | Проверить причину в контроллере; не считать истёкший access/квоту отзывом авторизации | При подтверждённом отзыве/блокировке аккаунта |

**Запреты:** никогда не копировать auth-файлы между слотами/раннерами, не выполнять `bw get` напрямую (только `kit secret-exec`), не использовать ноутбук и не запускать задачи на `work` в будни `09:00–18:00 МСК` без явного разрешения владельца.

## 5. Безусловные стоп-краны (Вариант A)

Останови затронутый контур и обратись к владельцу **только** в трёх случаях:
1. **Безопасность и данные:** любой PR с `owner-approval-always` (код подключений/учётных данных и скрипты ворот `required-checks.py`/`merge-gate.py` — одобрение на каждый PR отдельно), либо любое подтверждённое `DEFECT_DATA_LOSS` (незапрошенный Save / порча `.lgp` — стоп всей очереди).
2. **Внешние границы:** слияние `studio-capabilities → loginom` и любые запуски на `work` в будни `09:00–18:00 МСК`.
3. **Исчерпан бюджет / тупик:** исчерпаны **4 цикла доработки** по одной карточке (по ревью и/или живым провалам Studio), либо неустранимая поломка единственного раннера / `enrollment_required`.

## 6. Уборка и фиксация после пачки/волны

- Удали временные scratch-worktree (`git worktree remove --force ... && git worktree prune`), `.bundle`, временные каталоги сборок на build-раннере и `/tmp/install-*.sh` на QA-раннере.
- Проверь, что слоты QA свободны, зависших процессов CLI/Chromium нет, а основной checkout владельца чист (неотслеживаемые файлы сохранены).
- Запиши краткий итог волны (влитые PR, `MERGE_SHA`, пойманные баги Studio, критерий 3 чисел) в `kit record loginom-ai-agent journal` и обнови `kit record loginom-ai-agent note`.

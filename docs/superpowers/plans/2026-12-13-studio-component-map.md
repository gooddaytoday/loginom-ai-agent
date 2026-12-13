# Карта компонентов Studio и второй пилот — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Подготовить воспроизводимый навык исследования, перенести принятые карты без потерь, проверить методику на общих операциях подключений, SQLite и Кубе и улучшить её по доказанным результатам.

**Architecture:** Проектный навык координирует работу в Multica. Markdown остаётся единственным источником карты, а действующая команда `map-tools.py lint` проверяет её структуру. Координатор объединяет материалы, проверяющие подтверждают содержание.

**Tech Stack:** Markdown, Mermaid, Git, Python 3 (стандартная библиотека), Node.js (`node:test`), Bun, Gitleaks 8.30.1, Multica CLI, Loginom Studio 7.4.2 Enterprise.

**Spec:** [Согласованный проект](../specs/2026-12-13-studio-component-map-design.md) · [Замысел и первый пилот](../../intent/studio-component-coverage.md)

## Global Constraints

- **Сейчас выполнено только планирование.** Все флажки относятся к будущему исполнению по отдельной команде. После проверки плана остановиться. Создание задач и изменение настроек Multica начинаются только на этапе 6.
- База документов `eddfe8ef559c45c577f7c5a8ab31538f57fed3e2` в `studio-capabilities`, рабочая ветка `component-map`. В отдельной чистой копии продолжить с коммита плана. Чужой индекс, `studio-orchestrator`, активную волну, продукт, массовые испытания агента, слияние и публикацию не затрагивать. Будущий режим разработки по компонентам — отдельный проект.
- Цель — полное покрытие независимо от известных просьб. Исключение самостоятельной возможности требует решения владельца. Самостоятельное уточнение методики допустимо в рамках прежних целей, полноты, гарантий и полномочий.
- Документация и отчёт владельцу по-русски. Задания, переписка в Multica и рабочие инструкции трёх ролей по-английски. В Git только обезличенные сведения. Никаких личных путей, реальных реквизитов, адресов стендов, внутренних идентификаторов машин и сырых журналов.
- Русская Studio 7.4.2 Enterprise. На рабочей машине временные материалы только в `$HOME/storage/tmp`. Сервисы Loginom и проверки HTTP там запускать через `$HOME/.local/bin/loginom-bounded-run --` с абсолютной командой, 4 ГиБ и 15 минут на процесс, 6 ГиБ суммарно, без подкачки. При нехватке ресурсов использовать отдельную разрешённую Linux-машину с проверенными лимитами. Проверить действующие запреты в Multica. Не занимать ресурсы активной волны.
- Тестировать код по одному наблюдаемому изменению. Для каждого примера в задачах 2–4 сначала добавить только указанный тест, увидеть ожидаемое падение, затем внести минимальную правку и повторить проверку. Тесты запускать из `scripts/studio-capabilities`. Локальные имена навыков исполнения — `subagent-driven-development` и `executing-plans`. При правках кода применять `tdd`.

---

## Порядок и границы файлов

| Задача | Файлы и результат |
|---|---|
| 1 | `.agents/skills/studio-component-map/SKILL.md`, `references/{coverage-matrix,research,independent-review,multica,retrospective}.md` и `templates/{author,reviewer-astra,reviewer-gemini,component-readme,actions,technical}.md` внутри того же навыка. Правила и воспроизводимые формы |
| 2–4 | `scripts/studio-capabilities/map-tools.py` и `scripts/studio-capabilities/tests/map-tools.test.mjs`. Проверки структуры, связей и истории |
| 5 | `docs/studio-capabilities/map.md` и `components/{chart,rest-service,xsd-schemas}.md` внутри этого каталога. Каждая страница перемещается в одноимённый каталог с тремя файлами |
| 6–7 | Десять карточек Multica и их приложения. Репозиторий на этом этапе не меняется |
| 8 | `docs/studio-capabilities/components/{connections,sqlite,cube}/{README,actions,technical}.md`, связанные записи REST и XSD, `docs/studio-capabilities/map.md`. Интеграция и проверка шести компонентов |
| 9 | `docs/studio-capabilities/component-pilot-2.md` и только обоснованные изменениями разделы навыка. Итог и следующий шаг |

### Общие команды исполнителя

- [ ] В начале сессии проверить `git status --short --branch` и `git merge-base --is-ancestor eddfe8ef55 HEAD`. При изменении исходных карт сверить изменения и сохранить их. Не подменять базу первого пилота. Прочитать [защиту Git](../../security/secret-protection.md), убедиться в подключении hooks. Подготовить окружение из корня отдельной копии.

```sh
export TMPDIR="$HOME/storage/tmp"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
test -d "$TMPDIR" && test "$(git config --get core.hooksPath)" = .husky/_
test -x .husky/_/pre-commit && test "$(gitleaks version)" = "$(cat .gitleaks-version)"
mapdir=docs/studio-capabilities
skill=.agents/skills/studio-component-map
script=scripts/studio-capabilities
base=eddfe8ef559c45c577f7c5a8ab31538f57fed3e2
studio_map_tests() { (cd "$script" && node --test tests/map-tools.test.mjs); }
studio_map_checks() {
  python3 -B "$script/map-tools.py" lint "$mapdir" &&
  python3 -B "$script/map-tools.py" lint "$mapdir" --staged &&
  git diff --cached --check && git diff --cached --stat && bun run secrets staged
}
studio_map_tests
python3 -B "$script/map-tools.py" lint "$mapdir"
```

Если hooks отсутствуют, выполнить штатную установку из инструкции и `bun run prepare`, повторить проверки. Не продолжать после ошибки. Ожидается ноль ошибок. На каждом шаге коммита подготовить только перечисленные пути, проверить `git diff --cached --name-only`, убедиться, что все файлы принадлежат задаче, выполнить `studio_map_checks && git commit -m "сообщение из шага"`. Не коммитить при наличии посторонних подготовленных правок. При возвращении после перерыва повторно задать переменные и функции.

## Задача 1. Навык и единый формат

**Вход** — разделы 1–6 спецификации. **Выход** — один навык, пять справочников, шесть шаблонов. Формат ниже служит договорённостью между авторами, рецензентами и проверкой. Ключевые обозначения вынести в `references/coverage-matrix.md`, в остальных файлах ссылаться на него.

- [ ] Создать `SKILL.md` с полями `name: studio-component-map` и `description: Build, resume and review Loginom Studio component coverage maps in Multica, including blind inventories, live evidence and pilot retrospectives.` В теле описать два входа — перечень компонентов и номер существующей головной карточки. При возобновлении сначала восстановить назначения и доказательства. Привести оба примера вызова из задачи 6 этого плана. Вывод навыка — принятые карты, ограничения и отчёт. Явно запретить запуск разработки и слияния.
- [ ] В `coverage-matrix.md` перенести 15 вопросов и три шкалы из раздела 2 спецификации, правило эквивалентности, требование решения владельца, примеры поиска и перестановки XSD. В `research.md` дать порядок шагов 1–5 раздела 3 спецификации, фиксацию версии, наблюдений и границ. Разобрать разницу между кнопкой «Тестировать» и фактическим ответом REST. Не превращать техническое наблюдение в неподтверждённую причину.
- [ ] В `independent-review.md` внести шаги 6–7 раздела 3 спецификации и протокол задачи 7. В `multica.md` записать роли, проверку ресурсов, выдачу, возобновление и уборку из задач 6–8. В `retrospective.md` записать способ сравнения из задачи 9. Не копировать сюда меняющиеся имена машин или номера действующих заданий.
- [ ] Подготовить три самостоятельные англоязычные инструкции. Начинать каждую следующим текстом и добавлять соответствующий абзац. Координатор передаёт только текущую фазу, версию, разрешённые материалы и место сдачи. Включать нейтральный список 15 вопросов без примеров ответов.

> Work only on the assigned component and phase. Use a fresh session and designated personal test data. Before inventory freeze, use only the supplied Studio interface, help and acceptance sources. Until the lead releases each corresponding phase, do not read existing maps, product code, related issue discussions or other investigators' files. Report unintended exposure immediately. Keep raw material private. Return sanitized evidence in English. Never publish, commit, merge, run the AI Agent, reassign work or close issues. Report blockers with the exact condition for resuming.

| Файл в templates | Дополнение |
|---|---|
| author.md | Inventory visible controls, states and transitions. After release of the combined list, exercise each available action and meaningful boundary. Record before, after, reopen and verification method. Freeze Studio findings before assessing agent support. Deliver the three repository pages in Russian and a separate evidence journal. |
| reviewer-astra.md | Independently inventory test cases, states and boundaries. Compare the blind extract to your sealed list first. After both responses are sealed and the full map is released, verify every graph, action and source. Recheck changes and dependent actions. Audit agent capabilities, citations and technical evidence. Reproduce assigned critical cases, disputed outcomes and the section sample. Report corrections by action and confirm the revised files by digest. |
| reviewer-gemini.md | Independently seek alternate paths, hidden dependencies and interactions. Compare the blind extract to your sealed list first. After both responses are sealed and the full map is released, verify every graph, action and source. Recheck changes and dependent actions. Challenge completeness, reverse transitions and cross-component consistency. Reproduce assigned critical cases, disputed outcomes and the section sample. Report unique findings and confirm revised files by digest. |

- [ ] Подготовить три русских шаблона. Каждая проверяемая таблица имеет точную шапку из примера, строку разделителей и непустые ячейки. Внутри ячейки вертикальную черту записывать как `&#124;`. В служебных списках использовать одиночные номера через запятую и пробел. В обычном тексте диапазоны допустимы. Пример синтетический, его цифры не переносятся в отчёт.

````text
component-readme.md → README.md
# Пример
[Действия](actions.md) · [Технические наблюдения](technical.md)

| Компонент | Строк | Studio П/Пр/З/Н | Цель Т/Д/И/Р | Агент П/К/Ч/Пб/Н |
| --- | --- | --- | --- | --- |
| demo | 1 | 1/0/0/0 | 1/0/0/0 | 0/0/0/0/1 |

| № | Состояние | Основание |
| --- | --- | --- |
| 01 | Изучено | DEMO-01 |
| 02 | Неприменимо | У объекта нет команды создания |

```mermaid
flowchart LR
  a["Список"] -->|T01 Выбор| b["Строка выбрана"]
```

actions.md
| ID | Условие | Действие | Результат | Studio | Цель | Агент | Основание | Переход | Связь | Общее действие |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEMO-01 | Есть строка | Выбрать | Видно выделение | Подтверждено | Требуется | Не установлено | E01, A01 | T01 | — | — |

technical.md
| Действия | Наблюдение | Как проверить | Основание |
| --- | --- | --- | --- |
| DEMO-01 | Строка выделена | Сверить выделение и имя | E01 |
````

- [ ] В полном шаблоне README добавить версии, область, ссылки на просьбы, ограничения, легенду и все строки 01–15. Шкалы в сводке идут в порядке раздела 2 спецификации. В `map.md` текущая таблица с этой же шапкой содержит по строке на каталог. Старую сводку оставить отдельно. Текущая таблица считает локальные строки, включая исторические ссылки. Число уникальных результатов при необходимости считать отдельно по конечным целям ссылок.
- [ ] В каждом графе помечать переходы видимыми ключами `T01`, `T02` и далее с уникальностью в пределах компонента. Ключ группирует однотипные действия. Для обратных переходов с отличиями дать отдельные стрелки. Таблица действий группируется по разделам, при необходимости повторять шапку. Поле «Связь» содержит `—`, один целевой ID для эквивалентного результата, номер `LAB-…` с решением владельца для исключения или текст предложения для спорной применимости. Независимое поле «Общее действие» содержит `—` либо ID исходной общей операции из другого компонента. Это ссылка на каноническое описание, а не решение о применимости. Ссылки на общую операцию ведут сразу на строку без другой общей ссылки при любой целевой оценке. Для подсчёта единых результатов использовать поле «Общее действие» только при совпадении результатов. При различиях описать их локально, а ссылку на общий случай оставить в пояснении. Рядом с ID другой страницы дать навигационную ссылку вне проверяемой ячейки. В `technical.md` можно объединять номера с одинаковой проверкой. Для недостающих данных переноса явно писать, что неизвестно, и способ проверки.
- [ ] Проверить на бумаге три случая. При запросе «продолжи пилот» навык восстанавливает состояние без новых карточек. При просьбе реализовать команду передаёт вопрос разработке. При неоднозначном поведении сохраняет противоречие. Проверить все относительные ссылки, имена файлов и читаемость образца. Подготовить только `git add -- "$skill"`, сообщение `docs(studio): описать исследование компонентов и работу двух проверяющих`.

## Задача 2. Вертикальная проверка одной страницы

**Файлы задач 2–4** — `scripts/studio-capabilities/map-tools.py` (функция `lint(files)` и ветвь `main()`) и `scripts/studio-capabilities/tests/map-tools.test.mjs`. Переиспользовать `mapFixture(t, rows)`, `run(cwd, ...args)`, `git(dir, ...args)`. Вход `files` — словарь относительных путей и текста проверяемой версии. Выход — код 0 при успехе, 1 и диагностическое сообщение в стандартный поток ошибок при `ValueError`. На каждую правку ниже запускать `studio_map_tests` до и после. Не писать все тесты заранее.

- [ ] Добавить в существующий файл тестов помощник и первый тест. Внутри значений использовать `&#124;` для вертикальной черты. Табличный разделитель генерируется по шапке.

```js
function componentFixture(t) {
  const dir = mapFixture(t, [row("FILES-01", "Поддержано")])
  const folder = join(dir, "components/demo")
  mkdirSync(folder, { recursive: true })
  const table = (names, rows) => [names, names.map(() => "---"), ...rows]
    .map((values) => "| " + values.join(" | ") + " |").join("\n") + "\n"
  const summary = table(["Компонент", "Строк", "Studio П/Пр/З/Н", "Цель Т/Д/И/Р", "Агент П/К/Ч/Пб/Н"],
    [["demo", "1", "1/0/0/0", "1/0/0/0", "0/0/0/0/1"]])
  const matrix = table(["№", "Состояние", "Основание"], Array.from({ length: 15 }, (_, i) =>
    [String(i + 1).padStart(2, "0"), "Изучено", "DEMO-01"]))
  const graph = ["```mermaid", "flowchart LR", "a -->|T01 Выбор| b", "```", ""].join("\n")
  writeFileSync(join(dir, "map.md"), summary)
  writeFileSync(join(folder, "README.md"), summary + "\n" + matrix + "\n" + graph)
  writeFileSync(join(folder, "actions.md"), table(
    ["ID", "Условие", "Действие", "Результат", "Studio", "Цель", "Агент", "Основание", "Переход", "Связь", "Общее действие"],
    [["DEMO-01", "Есть строка", "Выбрать", "Видно выделение", "Подтверждено", "Требуется",
      "Не установлено", "E01, A01", "T01", "—", "—"]]))
  writeFileSync(join(folder, "technical.md"), table(
    ["Действия", "Наблюдение", "Как проверить", "Основание"],
    [["DEMO-01", "Строка выделена", "Сверить имя", "E01"]]))
  return dir
}

function rejectEdit(t, file, before, after, reason) {
  const dir = componentFixture(t)
  const clean = run(dir, "lint", ".")
  assert.equal(clean.status, 0, clean.stderr)
  const path = join(dir, file)
  const original = readFileSync(path, "utf8")
  const edited = original.replace(before, after)
  assert.notEqual(edited, original)
  writeFileSync(path, edited)
  const result = run(dir, "lint", ".")
  assert.equal(result.status, 1)
  assert.match(result.stderr, reason)
}

test("component action requires evidence", (t) => {
  rejectEdit(t, "components/demo/actions.md", "E01, A01", "", /actions.md.*пустая/)
})
```

- [ ] Убедиться, что текущая команда ошибочно вернула 0 для испорченной строки. Вызвать `lint_components(files)` в конце `lint` после прежних проверок. Ввести только чтение именованной таблицы и проверку строк. Разместить новые функции рядом с `lint`. Использовать готовый импорт `re`.

```python
ACTION = "ID|Условие|Действие|Результат|Studio|Цель|Агент|Основание|Переход|Связь|Общее действие"
SUMMARY = "Компонент|Строк|Studio П/Пр/З/Н|Цель Т/Д/И/Р|Агент П/К/Ч/Пб/Н"
MATRIX = "№|Состояние|Основание"
TECH = "Действия|Наблюдение|Как проверить|Основание"

def table(files, path, header):
    if path not in files:
        raise ValueError(f"{path}: нет страницы")
    names = header.split("|")
    rows = []
    active = False
    separator = False
    for number, line in enumerate(files[path].splitlines(), 1):
        if not line.startswith("|"):
            active = False
            continue
        cells = [x.strip() for x in line.strip().strip("|").split("|")]
        if cells == names:
            active = separator = True
            continue
        if not active:
            continue
        if not line.rstrip().endswith("|") or len(cells) != len(names) or not all(cells):
            raise ValueError(f"{path}:{number}: пустая ячейка или неверное число полей")
        if separator:
            if not all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells):
                raise ValueError(f"{path}:{number}: неверный разделитель")
            separator = False
            continue
        rows.append(cells)
    if not rows:
        raise ValueError(f"{path}: нет таблицы {names[0]}")
    return rows

def lint_components(files):
    folders = sorted({p.split("/")[1] for p in files if p.startswith("components/") and p.count("/") >= 2})
    for folder in folders:
        table(files, f"components/{folder}/actions.md", ACTION)
```

- [ ] Проверить отказ при отсутствии страницы. Добавить `renameSync` в существующий импорт `node:fs`. Выполнить тест, затем вызвать `table` для `README.md` с `MATRIX` и `technical.md` с `TECH` в том же цикле.

```js
test("component requires the technical page", (t) => {
  const dir = componentFixture(t)
  const path = join(dir, "components/demo/technical.md")
  renameSync(path, join(dir, "detached.md"))
  assert.match(run(dir, "lint", ".").stderr, /technical.md.*нет страницы/)
})
```

- [ ] Не пропустить лишнюю страницу или смесь двух форматов. Проверить оба случая по очереди, включая подготовленный индекс. После обнаружения отсутствующих обязательных страниц сверить набор всех путей. Пока нет каталогов компонентов, прежний плоский формат допускается. Защита от возврата на него после переноса добавляется в задаче 4.

```js
for (const name of ["components/demo/fourth.md", "components/demo.md"]) {
  test("rejects extra component path " + name, t => {
    const dir = componentFixture(t)
    git(dir, "init", "-q")
    writeFileSync(join(dir, name), "# Лишняя страница\n")
    git(dir, "add", ".")
    for (const flags of [[], ["--staged"]]) {
      assert.match(run(dir, "lint", ".", ...flags).stderr, /лишний файл/)
    }
  })
}
```

```python
    allowed = {f"components/{folder}/{page}" for folder in folders
               for page in ("README.md", "actions.md", "technical.md")}
    for path in files:
        if folders and path.startswith("components/") and path not in allowed:
            raise ValueError(f"{path}: лишний файл")
```

- [ ] Убедиться, что все старые проверки и неизменённая карта с плоскими страницами проходят. Проверить `python3 -B "$script/map-tools.py" lint "$mapdir"`. Изменения `git add -- "$script/map-tools.py" "$script/tests/map-tools.test.mjs"`. Сообщение `feat(studio): проверять состав и строки карты компонента`.

## Задача 3. Согласованность данных и связей

**Интерфейс** — `table(files, path, header)` из задачи 2. Испытания ниже записаны компактно. Добавлять по одному вызову `rejectEdit` в отдельном `test` и только соответствующую ветвь проверки. Для каждого случая сначала убедиться в отказе теста по нужной причине, затем в его успехе. Константы `actions`, `readme` и `technical` — пути внутри синтетической карты.

```js
const actions = "components/demo/actions.md"
const readme = "components/demo/README.md"
const technical = "components/demo/technical.md"

test("duplicate action", t => rejectEdit(t, actions, /[^\n]*DEMO-01[^\n]*/, "$&\n$&", /повтор DEMO-01/))
test("invalid rating", t => rejectEdit(t, actions, "Подтверждено", "Проверено", /оценка/))
test("draft action", t => rejectEdit(t, actions, "Подтверждено", "Не исследовано", /черновик/))
test("blocked without reason", t => rejectEdit(t, actions, "Подтверждено", "Заблокировано", /условие/))
test("excluded without decision", t => rejectEdit(t, actions, "Требуется", "Не требуется", /решение/))
test("missing alternative", t => rejectEdit(t, actions, "Требуется", "Покрывается другим способом", /связь/))
test("missing dimension", t => rejectEdit(t, readme, /.*15 \| Изучено.*\n/, "", /матрица/))
test("unknown transition", t => rejectEdit(t, readme, "T01", "T02", /переход/))
test("orphan technical evidence", t => rejectEdit(t, technical, "DEMO-01", "DEMO-99", /технические/))
test("wrong local total", t => rejectEdit(t, readme, "demo | 1", "demo | 2", /сводка/))
test("wrong global total", t => rejectEdit(t, "map.md", "demo | 1", "demo | 2", /сводка/))
```

- [ ] Собрать все строки перед проверкой межкомпонентных ссылок. Допустить несколько действий для одного перехода. Номер общей операции указывать в столбце «Общее действие». Локальные варианты со своим результатом остаются обязательными, со ссылкой на общий случай в тексте. Не вводить дублирующий файл учёта.

```python
SCALES = (
    ("Подтверждено", "Противоречие", "Заблокировано", "Не исследовано"),
    ("Требуется", "Покрывается другим способом", "Не требуется", "Требует решения"),
    ("Подтверждено", "Реализовано по коду", "Частично", "Подтверждённый пробел", "Не установлено"),
)

SOURCE = re.compile(r"\b(?:[A-Z]+[0-9]+|LAB-[0-9]+)\b")

def validate_action(path, row, by_id):
    key, _, _, result, studio, target, agent, evidence, edge, link, shared = row
    if not re.fullmatch(CARD_ID, key) or key in by_id:
        raise ValueError(f"{path}: неверный ID или повтор {key}")
    if any(row[i] not in scale for i, scale in enumerate(SCALES, 4)):
        raise ValueError(f"{path}: {key}: оценка")
    if studio == "Не исследовано":
        raise ValueError(f"{path}: {key}: черновик")
    if studio == "Заблокировано" and not ("Причина — " in result and "Продолжить — " in result):
        raise ValueError(f"{path}: {key}: укажите причину и условие")
    if studio == "Противоречие" and len(set(re.findall(r"\bE[0-9]+\b", evidence))) < 2:
        raise ValueError(f"{path}: {key}: нужны два наблюдения")
    if not SOURCE.search(evidence):
        raise ValueError(f"{path}: {key}: нет основания")
    if target == "Покрывается другим способом" and not re.fullmatch(CARD_ID, link):
        raise ValueError(f"{path}: {key}: нужна связь с результатом")
    if target == "Не требуется" and not ISSUE_ID.fullmatch(link):
        raise ValueError(f"{path}: {key}: нужно решение владельца")
    if (target == "Требуется" and link != "—") or (target == "Требует решения" and link in {"-", "—"}):
        raise ValueError(f"{path}: {key}: неверная связь")
    by_id[key] = row

def totals(folder, rows):
    return [folder, str(len(rows))] + [
        "/".join(str(sum(row[i] == label for row in rows)) for label in scale)
        for i, scale in enumerate(SCALES, 4)
    ]
```

- [ ] К предыдущим тестам по очереди добавить примеры для двух наблюдений, пустого основания и необоснованной позиции владельца. Для новых журналов резервировать E с номером для наблюдения Studio, A для разбора кода. Два номера E должны ссылаться на два разных опыта. Перечислять их явно, без диапазона. Для старых записей сверить нумерацию с журналом и сохранить старые ссылки. Если подходящие опыты имеют другие обозначения, дописать две ссылки E с расшифровкой на технической странице после исходных оснований. Для технической страницы тоже требуется узнаваемый номер источника. В `actions.md` использовать формулировки из `validate_action` для заблокированных строк. Оба опыта при противоречии и границу «Частично» рецензент сверяет с исходными записями. Сам номер карточки не заменяет решения владельца.

```js
test("two observations", t => rejectEdit(t, actions, "Подтверждено | Требуется | Не установлено | E01, A01",
  "Противоречие | Требуется | Не установлено | E01", /два наблюдения/))
test("code is not a second observation", t => rejectEdit(t, actions, "Подтверждено", "Противоречие", /два наблюдения/))
test("technical note requires a citation", t => rejectEdit(t, technical, "E01", "по памяти", /технические/))
test("empty reference", t => rejectEdit(t, actions, "E01, A01", "—", /нет основания/))
test("pending proposal", t => rejectEdit(t, actions, "Требуется", "Требует решения", /связь/))
```

- [ ] Проверять графы только внутри блоков Mermaid, а номера действий в технической таблице и матрице — в рамках компонента. Следующий фрагмент заменяет цикл `for folder in folders` из задачи 2 внутри `lint_components`. Сохранить проверку `allowed` после нового цикла. Матрица использует состояния «Изучено», «Неприменимо» и «Заблокировано». Последнее требует причины и условия продолжения.

```python
    if not folders:
        return
    by_id = {}
    owner = {}
    summary = []
    for folder in folders:
        prefix = f"components/{folder}/"
        readme = prefix + "README.md"
        rows = table(files, prefix + "actions.md", ACTION)
        for row in rows:
            validate_action(prefix + "actions.md", row, by_id)
            owner[row[0]] = folder
        ids = {row[0] for row in rows}
        matrix = table(files, readme, MATRIX)
        if sorted(row[0] for row in matrix) != [f"{n:02}" for n in range(1, 16)]:
            raise ValueError(f"{readme}: матрица 01–15")
        for number, state, detail in matrix:
            if ((state == "Изучено" and set(detail.split(", ")) <= ids)
                or (state == "Неприменимо" and detail not in {"-", "—"})
                or (state == "Заблокировано" and "Причина — " in detail and "Продолжить — " in detail)):
                continue
            raise ValueError(f"{readme}: матрица {number}")
        diagrams = re.findall(r"```mermaid\s*\n(.*?)```", files[readme], re.S)
        edges = re.findall(r"\|(T[0-9]+) ", "\n".join(diagrams))
        if len(edges) != len(set(edges)) or set(edges) != {row[8] for row in rows}:
            raise ValueError(f"{readme}: переходы")
        notes = table(files, prefix + "technical.md", TECH)
        if {key for note in notes for key in note[0].split(", ")} != ids or any(
            not SOURCE.search(note[3]) for note in notes
        ):
            raise ValueError(f"{prefix}technical.md: технические сведения")
        expected = totals(folder, rows)
        if table(files, readme, SUMMARY) != [expected]:
            raise ValueError(f"{readme}: сводка")
        summary.append(expected)
    for key, row in by_id.items():
        common = row[10]
        if common != "—" and (common not in by_id or owner[common] == owner[key] or by_id[common][10] != "—"):
            raise ValueError(f"{key}: неверная общая связь")
        if row[5] == "Покрывается другим способом":
            target = by_id.get(row[9])
            if target is None or target[5] != "Требуется":
                raise ValueError(f"{key}: связь ведёт не к самостоятельному действию")
    if sorted(table(files, "map.md", SUMMARY)) != summary:
        raise ValueError("map.md: сводка")
```

- [ ] Проверить положительный пример общего результата и отказ при его подмене. Тест положить после `componentFixture`. Для неизвестной ссылки числа в сводках должны оставаться правильными. Для эквивалентного способа «Связь» ведёт на обязательное действие. Для общего описания «Общее действие» может ссылаться и на строку с открытым решением. В обоих случаях цепочки в пределах одного поля, циклы и ссылка на себя исключены.

```js
test("shared action has a local source and a real target", (t) => {
  const dir = componentFixture(t)
  const other = join(dir, "components/other")
  mkdirSync(other)
  for (const name of ["README.md", "actions.md", "technical.md"]) {
    const source = readFileSync(join(dir, "components/demo", name), "utf8")
    writeFileSync(join(other, name), source.replaceAll("DEMO-01", "OTHER-01")
      .replace("demo | 1", "other | 1").replace("T01 | — | —", "T01 | — | DEMO-01"))
  }
  const map = join(dir, "map.md")
  const top = readFileSync(map, "utf8")
  writeFileSync(map, top + "| other | 1 | 1/0/0/0 | 1/0/0/0 | 0/0/0/0/1 |\n")
  const ok = run(dir, "lint", ".")
  assert.equal(ok.status, 0, ok.stderr)
  const path = join(other, "actions.md")
  writeFileSync(path, readFileSync(path, "utf8").replace("DEMO-01", "OTHER-01"))
  assert.match(run(dir, "lint", ".").stderr, /связь/)
})
```

- [ ] Запустить `studio_map_tests`, проверить положительные и отрицательные случаи. Подготовить `git add -- "$script/map-tools.py" "$script/tests/map-tools.test.mjs"`, сообщение `feat(studio): сверять оценки, переходы и сводки компонентов`.

## Задача 4. Сохранность номеров и проверка индекса Git

**Вход** — содержимое проверяемой карты и имена, сохранённые в предыдущем коммите этой копии. **Выход** — отказ при утрате прежнего ID действия или просьбы даже при неизменных итоговых числах. Сравнивать множества номеров, чтобы разрешить добавления и правки статусов. Не обращаться к сети или основной рабочей копии.

- [ ] Добавить тест для смены номера во всех связанных таблицах и проверить ожидаемое падение. Проверяемый Git-репозиторий создаётся в отдельной временной папке. Вариант без коммитов уже проверяется прежним тестом `lint --staged`.

```js
test("preserves committed IDs and reads only staged component content", (t) => {
  const dir = componentFixture(t)
  const path = join(dir, actions)
  writeFileSync(path, readFileSync(path, "utf8").replace("| DEMO-01 |", "|DEMO-01|"))
  git(dir, "init", "-q")
  git(dir, "add", ".")
  git(dir, "-c", "user.name=Map Fixture", "-c", "user.email=map@example.invalid", "commit", "-qm", "base")
  const files = [readme, actions, technical].map(name => join(dir, name))
  const old = files.map(path => readFileSync(path, "utf8"))
  files.forEach((path, i) => writeFileSync(path, old[i].replaceAll("DEMO-01", "DEMO-02")))
  assert.equal(run(dir, "lint", ".", "--staged").status, 0)
  assert.match(run(dir, "lint", ".").stderr, /утрачен DEMO-01/)
  git(dir, "add", "components")
  files.forEach((path, i) => writeFileSync(path, old[i]))
  assert.match(run(dir, "lint", ".", "--staged").stderr, /утрачен DEMO-01/)
  assert.equal(run(dir, "lint", ".").status, 0)
})
```

- [ ] Следующий отдельный тест проверяет возврат к старой структуре с тем же номером. После проверки утраты ID включить обработку признака формата из фрагментов ниже.

```js
test("rejects rollback to a flat page in both modes", t => {
  const dir = componentFixture(t)
  git(dir, "init", "-q")
  git(dir, "add", ".")
  git(dir, "-c", "user.name=Map Fixture", "-c", "user.email=map@example.invalid", "commit", "-qm", "base")
  renameSync(join(dir, "components/demo"), join(dir, "removed"))
  writeFileSync(join(dir, "components/demo.md"), "| DEMO-01 | Старая строка |\n")
  git(dir, "add", "components")
  for (const flags of [[], ["--staged"]]) {
    assert.match(run(dir, "lint", ".", ...flags).stderr, /возврат к плоскому формату/)
  }
})
```

- [ ] Добавить функцию чтения номеров из `HEAD` рядом со `staged_files`. Собирать только строки действий из трёх исходных страниц и новых `actions.md`, без упоминаний в тексте. Отдельно учитывать номера просьб из `index.tsv`. Старая карта из тестовой папки вне Git должна по-прежнему проверяться самостоятельно.

```python
def preserved_ids(directory):
    prefix = git("-C", directory, "rev-parse", "--show-prefix", check=False)
    if prefix.returncode:
        return set()
    if git("-C", directory, "rev-parse", "--verify", "--quiet", "HEAD", check=False).returncode:
        return set()
    entries = git("-C", directory, "ls-tree", "-r", "-z", "HEAD", "--", "index.tsv", "components").stdout
    result = set()
    for entry in entries.split(b"\0"):
        if not entry:
            continue
        info, raw = entry.split(b"\t", 1)
        name = os.fsdecode(raw)
        if name != "index.tsv" and not re.fullmatch(r"components/(?:[^/]+\.md|[^/]+/actions\.md)", name):
            continue
        content = git("-C", directory, "cat-file", "blob", info.split()[2].decode()).stdout.decode()
        if name == "index.tsv":
            result.update(("request", line.split("\t")[0]) for line in content.splitlines()[1:] if line)
        elif name.endswith("/actions.md"):
            result.add(("format", "components"))
            result.update(("action", row[0]) for row in table({name: content}, name, ACTION))
        else:
            result.update(("action", key) for key in re.findall(r"^\| ([A-Z]+-[0-9]+) \|", content, re.M))
    return result
```

- [ ] Оставить регулярное выражение для старых страниц. С обеих сторон новые ID получать из одной и той же функции `table`, которая допускает отсутствие пробелов у границ ячеек. Передавать в `lint(files, previous)` результат `preserved_ids(args.directory)` вторым аргументом после словаря файлов, не меняя выбор между диском и `staged_files`. В конце `lint` после `lint_components(files)` сравнить два множества. В новом формате учитывать только реально разобранные действия. Прежние плоские страницы учитывать до единого коммита переноса.

```python
    current = {("request", row["id"]) for row in index_rows(files["index.tsv"])}
    if ("format", "components") in previous and not any(
        re.fullmatch(r"components/[^/]+/actions\.md", p) for p in files
    ):
        raise ValueError("возврат к плоскому формату")
    for path, content in files.items():
        if re.fullmatch(r"components/[^/]+/actions\.md", path):
            current.add(("format", "components"))
            current.update(("action", row[0]) for row in table(files, path, ACTION))
        elif re.fullmatch(r"components/[^/]+\.md", path):
            current.update(("action", key) for key in re.findall(r"^\| ([A-Z]+-[0-9]+) \|", content, re.M))
    for kind, key in sorted(previous - current):
        raise ValueError(f"{kind}: утрачен {key}")
```

- [ ] Отдельным циклом проверить утрату просьбы во вложенном пути, как в реальном проекте. В тестах использовать `writeIndex` и `git` из того же файла. Если проверка уже проходит благодаря общему алгоритму, оставить её как регрессионную. Не менять поведение ради искусственного падения.

```js
test("a nested map retains previous requests", (t) => {
  const root = temporaryDirectory(t)
  const dir = join(root, "docs/studio-capabilities")
  mkdirSync(join(dir, "areas"), { recursive: true })
  writeIndex(dir, [row("FILES-01", "Поддержано"), row("FILES-02", "Поддержано")])
  writeFileSync(join(dir, "areas/storage.md"), "## FILES-01\n## FILES-02\n")
  git(root, "init", "-q")
  git(root, "add", ".")
  git(root, "-c", "user.name=Map Fixture", "-c", "user.email=map@example.invalid", "commit", "-qm", "base")
  writeIndex(dir, [row("FILES-02", "Поддержано")])
  git(root, "add", "docs")
  assert.match(run(root, "lint", dir, "--staged").stderr, /утрачен FILES-01/)
})
```

- [ ] Проверить `studio_map_tests` и обе команды `lint` из общей проверки. Убедиться, что `summary`, `next`, `migrate` и проверка приватных ссылок работают по прежним правилам. Убрать повторный разбор реестра и таблиц, используя уже вычисленные наборы после зелёных тестов. Подготовить `git add -- "$script/map-tools.py" "$script/tests/map-tools.test.mjs"`, сообщение `feat(studio): защищать идентификаторы карты при переносе`.

## Задача 5. Перенос трёх принятых карт

**Вход** — `$base`, исходные файлы и 23 приложения LAB-5150. **Выход** — три каталога, девять страниц и обновлённая навигация. Инвентаризации следующего пилота передавать отдельно от этих материалов.

- [ ] Сверить контрольные суммы файлов с итоговым комментарием LAB-5150. Получить через Multica только необходимые для сверки обезличенные журналы и заключения. Сохранить их исходные имена, номера карточек и локальные обозначения источников. Если версия отличается, определить причину до переработки.
- [ ] В каждом каталоге перенести вводную часть, сводку, графы и ограничения в `README.md`, исходные таблицы в `actions.md`, технические пояснения и способы сверки в `technical.md`. Сначала выполнить на `chart` с одним разделом как проверку формата. Повторять по одному разделу. Повысить относительные пути на один уровень, перенести определения ссылок к местам использования, исправить якоря и ссылки из `map.md`. Для образования пары «уникальный номер — строка» оставить неизменными номера с ведущими нулями.
- [ ] Сохранить значения исходной колонки доказательств без удаления ссылок. Дополнения и пояснения о смене оценок разместить в `technical.md`. Наблюдения по умолчанию переводить из «Проверено» в «Подтверждено» только после проверки на противоречия. Отдельно разобрать CHART-224/225 и ошибки закрытия. Вынести шесть блокировок CHART-161/164, REST-123/125/126/127 с причинами и условиями. Сохранить пояснения REST-106 и XSD-98 вне таблиц действий. Сопоставить поиск по метке REST-27 и XSD-11, разделить чтение и выделение. Для XSD-134 сверить реальное значение значка с правилом на `3fa850640e`. Не переносить вывод другой ветки на эту версию.
- [ ] Не заполнять пробелы предположениями. Указать недостающую техническую проверку и способ её выполнить. Доступные спорные случаи воспроизвести точечно на разрешённом стенде по правилам задачи 6 без запуска новых исследователей. Отложенные до проверки общей части расхождения перечислить явно. Сохранить исторические итоги отдельным блоком. Новую сводку посчитать из таблиц. Прежние плоские страницы убрать только после переноса всех материалов.
- [ ] Проверить номера и основания построчно из корня копии. В исходных таблицах семь ячеек, в новых одиннадцать. Перед проверкой сохранить прежние обозначения ссылок и текст доказательств. При осознанном уточнении дать дополнительные сведения на технической странице без потери исторического основания.

```sh
python3 -B - <<'PY'
from pathlib import Path
import re, subprocess
root = Path("docs/studio-capabilities/components")
def rows(text, count, evidence):
    out = {}
    for line in text.splitlines():
        if re.match(r"^\| (CHART|REST|XSD)-\d+ \|", line):
            cells = [cell.strip() for cell in line.strip("|").split("|")]
            assert len(cells) == count and cells[0] not in out, line[:48]
            out[cells[0]] = cells[evidence]
    return out
for slug, n, graphs in [("chart",306,6), ("rest-service",290,11), ("xsd-schemas",255,6)]:
    old = subprocess.check_output(["git","show",f"eddfe8ef55:{root}/{slug}.md"], text=True)
    before = rows(old, 7, 6)
    after = rows((root/slug/"actions.md").read_text(), 11, 7)
    missing = [k for k, value in before.items() if k not in after or
               not (after[k] == value or after[k].startswith(value + ", "))]
    assert len(before) == n and not missing, (slug, missing)
    assert (root/slug/"README.md").read_text().count("```mermaid") >= graphs
    print(slug, len(before), "основания сохранены")
PY
git diff --exit-code "$base" -- "$mapdir/index.tsv" "$mapdir/families.tsv" "$mapdir/areas"
```

- [ ] Ожидается 306 + 290 + 255 совпадений. При отличиях соседней разработки сравнить эти файлы также с началом собственной работы и подтвердить отсутствие правок от переноса. В исторических реестрах базы по 284 записи, девять страниц областей. Сделать отдельную сверку вложенных ссылок, заголовков и читаемости всех графов в доступном локальном просмотрщике Mermaid. Визуально проверить обратные пути и соответствие ключей строкам. Не использовать публичные сервисы для внутренней документации.
- [ ] Запустить `studio_map_tests`. Подготовить `git add -- "$mapdir/map.md" "$mapdir/components"` в чистой копии и проверить список. Сообщение `docs(studio): перенести три карты с исходными основаниями`. Сохранить идентификатор коммита для сравнения с итогом задачи 8.

## Задача 6. Запуск и возобновление второго пилота

**Вход** — принятый навык и готовая карта после задачи 5. **Выход** — подтверждённые версии среды, состав и дерево из десяти карточек. Вызовы навыка для проверки двух маршрутов:

> $studio-component-map Проведи второй пилот. Общие операции со списком и карточками подключений, SQLite и Куб. Сохрани приоритет действующей волны.

> $studio-component-map Продолжи второй пилот по номеру головной карточки из журнала. Сначала проверь текущие назначения, версии и следующие действия.

- [ ] Перед любым созданием сверить журнал проекта и существующие карточки. Получить актуальные назначения через `kit fleet preview --group mine` и `kit runner-auth list`. Сверить роли с правилами соответствующих навыков. Проверить состояние рабочего места и запреты. На каждой выделенной машине проверить отклик назначенной модели, браузер, вход под своим пользователем, доступ к личной папке, локаль ru-RU и версию Enterprise 7.4.2. Подтвердить доступ к синтетическим данным, справке и корпусу `detailed-test-cases`. Для сопоставимости исходный корпус `67022a473fa2c6389333200bcb4a8aa19e7caa84`. Если версия меняется, задокументировать различия. Не переносить файлы авторизации между исполнителями.
- [ ] Использовать действующий профиль оператора Multica. Назначения брать из фактического списка. Перед изменением проверять точное совпадение имени, модели и проекта, доступность и отсутствие активного задания. Не выводить персональные настройки в отчёт. Пример команд для установленного клиента из закрытого рабочего каталога внутри `$TMPDIR`:

```sh
mc="$HOME/.local/share/agent-kit/tools/multica-0.10.0"
studio_multica() { "$mc" --profile manual-testing-operator "$@"; }
studio_multica issue search --help
studio_multica agent list --output json | jq '[.[] | {name,status,model,max_concurrent_tasks}]'
studio_multica runtime list --help
studio_multica issue create --help
studio_multica issue assign --help
studio_multica issue comment add --help
```

- [ ] Проверить фактическую передачу контекста в свежем сеансе до выдачи исследовательских материалов. Если новый запуск получает прежние комментарии, в карточках держать до раскрытия только нейтральные задания, контрольные суммы и сообщения о готовности. Списки и журналы сдавать координатору в раздельных закрытых каталогах. Не выдавать общий репозиторий и готовую карту на инвентаризации. При преждевременном раскрытии материала пометить проверку несамостоятельной и повторить в чистом сеансе. Не засчитывать заражённую выборку как независимую.
- [ ] При первом запуске сохранить предыдущие рабочие инструкции трёх свободных `studio-coverage-01…03` вне Git. Обновить только их привязанные к LAB-5150 инструкции, оставить `gpt-6.3-astra`, `ultra`, приватность и одну одновременную работу. Постоянный текст задаёт общие границы, текущая фаза и роль передаются отдельным заданием. Выбрать свободную совместимую среду для `studio-coverage-04`. Создать его с моделью `gemini-4-neon-medium`, приватной видимостью и лимитом одного задания. При возобновлении сначала сверить запуски и текущие назначения, пропустить настройку уже работающих агентов, не ждать одновременной доступности всех троих Astra. При наличии такого агента проверить его вместо дублирования. Не изменять агента «Исследователь Studio — Gemini Neon». Проверить результат чтением настроек.
- [ ] Восстановить или создать дерево. Головная карточка `Studio component map · Pilot 2` в проекте Loginom AI без назначенного исполнителя, три дочерние `Connections · shared operations`, `SQLite` и `Cube`. У каждой две дочерние `Independent review · Astra` и `Independent review · Gemini`. Не раскрывать заранее перечни возможностей. Переменные ниже получают из проверенных объектов сессии. `project` — ID проекта Loginom AI, `title` — точное название из этого пункта, `parent` — номер фактического родителя, `brief` — относительное имя англоязычного задания, `issue` и `agent` — идентификаторы проверенной карточки и исполнителя. Для корня убрать аргумент `--parent`. Перед созданием каждого потомка проверить `issue children`, после — родителя и отсутствие дубликатов.

```sh
studio_multica issue children "$parent" --output json
studio_multica issue create --project "$project" --parent "$parent" --title "$title" \
  --description-file "$brief" --pr-auto-complete off
studio_multica issue get "$issue"
studio_multica issue runs "$issue" --active --output json
studio_multica issue assign "$issue" --to-id "$agent" --no-start
```

- [ ] Распределить по таблице раздела 4 спецификации. Для фактического запуска использовать `issue assign` без `--no-start` при первичной выдаче или штатный запуск следующей фазы через интерфейс Multica. Проверить новую запись `issue runs` и отдельный сеанс. Не считать назначение фактом запуска. Новые карточки и агенты создаются только при отсутствии соответствующих записей. При возобновлении сначала прочитать `issue get`, `issue children` на двух уровнях, `issue runs` и отметки готовности. Продолжить от первого отсутствующего результата. Повторный вход должен сохранить те же 10 карточек и не дублировать действующий запуск.
- [ ] При первом готовом задании Gemini, которое ждёт из-за занятости единственного проверяющего, проверить доступные совместимые ресурсы. Если они свободны, добавить `studio-coverage-05`, затем при сохраняющейся очереди `studio-coverage-06` с той же моделью, приватностью и лимитом 1. Если нет, оставить очередь. Отдельная карточка проверки на компонент одна, дополнительные машины обрабатывают другие компоненты. Записать основание расширения в головной карточке.

## Задача 7. Исследование и два независимых заключения

**Вход** — роли и изолированные материалы задачи 6. **Выход** — три сверенных комплекта страниц, перечни, протоколы и два заключения на каждый комплект. Каждая галочка ниже выполняется по каждому компоненту. При длительной работе отмечать в головной карточке текущую фазу по каждому из трёх компонентов. Опрос вести в активной сессии, не создавать автоматизаций.

- [ ] Сначала выдать каждой Astra инвентаризацию проверяемого компонента, затем авторского. Gemini берёт свободное задание. До сдачи перечней доступны только нейтральная матрица, интерфейс, справка и тестовые источники. Запросить по каждому наблюдению состояние, действие, результат, границу и источник. До раскрытия зафиксировать по три перечня с контрольными суммами на компонент, всего девять.
- [ ] Свести перечни по состоянию, действию и результату. Для каждой позиции отметить авторство, этап первого появления (исходный перечень, сведение, исследование или ревью), решение об объединении и основание каждой перемены. При дроблении сохранять связь с исходной позицией. Сохранить единичные находки и разногласия. При готовности трёх перечней передавать объединённый список автору, не ожидая остальных компонентов. Общие операции отделить от SQLite до их повторного использования.
- [ ] Автор проходит все 15 направлений и каждую доступную значимую границу. Для каждого опыта сохранить начальные условия, шаг, фактический результат, способ повторной сверки, влияние на соседей, отмену и сохранность. Версию Studio и роль указывать в начале журнала, отклонения — рядом с опытом. Для технических наблюдений отделить факты от гипотез.

| Тема | Что обязательно проверить сверх обхода матрицы |
|---|---|
| Общие операции, `connections`, префикс `CONNUI` | Смешанные типы в одном модуле по CONN-22, поиск точной и повторяющейся метки, выбор и фильтрация, включение группировки и возврат, активные и смешанные выделения, переименование, доступ, клон, удаление при наличии потребителя. Проверить, что происходит с другой карточкой и в другом модуле. Сверить с REST-25/27 и XSD-09/11 |
| `sqlite`, префикс `SQLITE` | Режимы в памяти и в файле, допустимые и пустые значения, смена режима туда и обратно, адрес и автоматическая метка, проверка и активация, ссылка и независимость копии. Сверить с CONN-01–09 и фактическим объёмом LAB-5093 |
| `cube`, префикс `CUBE` | Пустая карточка, строки, столбцы, факты, несколько измерений, смена агрегации, проверяемые вручную суммы и итоги, пустые значения и дубли, перестановка и удаление, повторный вход, отчёт и экспорт при доступности. Сверить границу VIEW-08 и LAB-5111 |

- [ ] Эти примеры проверяет координатор **после** фиксации независимых списков. Сначала заморозить результаты Studio. Затем отдельно выдать исходный код, навыки, карту и отчёты испытаний. Привязать выводы к версии кода и доказанным режимам. Прошедший сценарий одного поставщика не распространять на другой.
- [ ] До ревью сохранить первую полную версию и численность строк. Независимо от авторов выбрать минимум два разных результата из уже учтённых действий каждого компонента для удаления из контрольной копии. Сохранить ключ отдельно. Показать обоим проверяющим один и тот же перемешанный текст условий, действий и результатов без исходных номеров, сводок, подсказок и ссылок. Сверить полноту с их ранее запечатанными списками. Зафиксировать оба ответа до раскрытия оригинала. Удалённые строки остаются в оригинале и не считаются реальными находками. Только после фиксации обоих ответов разобрать контрольные исключения. При пропуске установить причину, повторить проверку раздела, записать исходный результат как есть.
- [ ] Открыть полные материалы обоим проверяющим. Каждый сверяет графы, действия и источники в полном объёме. После исправлений каждый повторно проверяет изменённые и зависящие от них действия. Вести перечень независимых повторов с номером действия, видом риска, исполнителем, наблюдением и источником. Для потери настроек, сохранения, удаления, изменения соседей и неожиданных результатов обязателен хотя бы один повтор другим исследователем. Спорное повторяют оба. Для остального выбрать по примеру из каждого функционального раздела с доступными действиями. Сопоставить покрытие повторов с перечнем рисков до приёмки.
- [ ] Сверить замечания с реальным поведением и требованиями. Получить от автора один набор исправлений за цикл. После двух содержательных циклов описать причину повторения и изменить подход. Технические сбои восстанавливать отдельно, не обнуляя принятые доказательства. Для неразрешимого расхождения указать оба наблюдения. Для внешнего препятствия записать условие продолжения. Изменение полномочий или исключение функции передавать владельцу.
- [ ] Обоим рецензентам подтвердить итоговые контрольные суммы страниц и журнала после проверки изменений. Если при интеграции изменился смысл, снова проверить затронутые позиции. При каждом перерыве сохранять в головной карточке принятые версии, препятствия, состояние проверок и ближайшее действие.

## Задача 8. Интеграция и приёмка

**Вход** — три проверенных комплекта и перенесённые карты. **Выход** — шесть каталогов с общей навигацией, подтверждённая история и архив.

- [ ] Последовательно добавить `connections`, `sqlite`, `cube`. У каждого три страницы и своя строка в общей сводке. Для каждого значимого перехода найти соответствующие строки и убедиться, что рисунок нормально читается в ширине страницы. Проверить прямые и обратные ссылки из навигации. Выявленные пробелы исправить до фиксации.
- [ ] Только теперь заменить повторяющиеся описания общих операций REST, XSD и SQLite ссылками на `CONNUI` при подтверждённой эквивалентности. Оставить исторические ID, локальные условия, доказательства и различия. Спорные эквивалентности не объединять. Согласовать с проверяющими окончательные страницы, включая уточнённые общие ссылки и смешанную группировку.
- [ ] Сверить решение владельца для каждого «Не требуется». При отсутствии решения оставить «Требует решения» и включить в общий список. По всем шести компонентам проверить матрицы, действующие статусы, примеры и ограничения, оба заключения по каждой новой карте, отсутствие оставленных доступных действий без проверки. Разделить наблюдения LAB-5150 и новые доказательства.
- [ ] Повторить построчную проверку задачи 5, `studio_map_tests` и сравнение исторических файлов. Убедиться, что `git diff --name-only "$base"` затрагивает только согласованные пути. Подготовить `git add -- "$mapdir/map.md" "$mapdir/components"`. Выполнить общие проверки. Сообщение `docs(studio): добавить проверенные карты подключений, SQLite и Куба`.
- [ ] Прикрепить в Multica очищенные перечни, протокол объединения, отчёты и подтверждения точной версии. Проверить контрольные суммы скачанных копий. Если архивирование не удалось, сохранить подтверждённую версию локально и отметить, что перенос доказательств не завершён. Закрывать дочерние карточки после сверки. Удалять только собственные подтверждённые временные материалы, отключать только свои тестовые сервисы и сеансы.

## Задача 9. Разбор и корректировка навыка

**Вход** — временные отметки, версии карт, происхождение действий и протоколы проверок. **Выход** — отчёт `docs/studio-capabilities/component-pilot-2.md`, уточнения навыка по результатам и отметка завершения головной карточки.

- [ ] По каждому компоненту и в целом записать размеры авторского списка, обоих независимых списков, их объединения, первой полной карты перед ревью и принятой карты. Различать новые возможности, дробление, объединение, переоценку и отклонённые замечания. Отдельно вывести число новых результатов при сведении, после опытов автора и после ревью. Вести поправки на дробление и объединение отдельно. Для неполных данных указать нижние границы и недостающие сведения. Отдельно посчитать подтверждённые уникальные находки Astra и Gemini по совпадающим состояниям, действиям и результатам. Выделить находки, которые существовали до обмена материалами.
- [ ] Сопоставить с LAB-5150 только сравнимые стадии. Рост после ревью равен `100 × (принято − до ревью) / до ревью`, при нулевой базе показатель не вычисляется. База 466 → 851 даёт 82,6%. Сравнить 845 наблюдений из 851 с отдельной разбивкой подтверждений и противоречий. Считать время от создания до завершения головной карточки и запуски исследователей по `issue runs` всех девяти рабочих карточек, исключить дубли по ID запуска. Сверить с 4 ч 4 мин и 27 запусками первого пилота. Через `issue usage` показать доступные затраты, отдельно запуски без данных, без выдуманных нулей. Вклад координатора не смешивать с исполнителями.
- [ ] Показать число подтверждённых и снятых замечаний, обнаруженных контрольных пропусков по каждому проверяющему и неустранённых ограничений. Приложить список вопросов владельцу с последствиями решений. Для каждого изменения навыка записать пример, причину, уточнение и способ проверки в следующем пилоте. Если полезных изменений нет, оставить навык как есть. Не снижать обязательные гарантии.
- [ ] Повторить проверки изменённых ссылок и трёх сценариев из задачи 1. Сохранить итог, идентификатор коммита карт, ссылки на доказательства и следующий шаг в головной карточке. До закрытия указывать промежуточную длительность. После сверки закрыть головную карточку, взять точное время перехода из `issue timeline`, обновить длительность в отчёте до его коммита.
- [ ] Подготовить только отчёт и изменённые файлы навыка. Сообщение `docs(studio): подвести итоги второго пилота и уточнить методику`. Завершить проверку `bun run secrets range "$base" HEAD`, `git diff --check "$base" HEAD` и `git status --short --branch`. Идентификатор итогового коммита и ссылку на отчёт записать в журнале проекта. Не сливать ветку и не начинать следующую волну.

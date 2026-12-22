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
| 1 | `.agents/skills/studio-component-map/SKILL.md`, `references/{coverage-matrix,research,independent-review,multica,retrospective}.md` и `templates/{author,reviewer-astra,reviewer-claude,component-readme,actions,technical}.md` внутри того же навыка. Правила и воспроизводимые формы |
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
| reviewer-astra.md | Independently inventory test cases, states and boundaries. Inspect the blind extract for gaps before receiving your sealed inventory. Submit this report separately, then reconcile the extract with that inventory. Only after both reviewers have submitted both reports and the full map is released, verify every graph, action and source. Recheck changes and dependent actions. Audit agent capabilities, citations and technical evidence. Reproduce assigned critical cases, disputed outcomes and the section sample. Report corrections by action and confirm the revised files by digest. |
| reviewer-claude.md | Independently seek alternate paths, hidden dependencies and interactions. Inspect the blind extract for gaps before receiving your sealed inventory. Submit this report separately, then reconcile the extract with that inventory. Only after both reviewers have submitted both reports and the full map is released, verify every graph, action and source. Recheck changes and dependent actions. Challenge completeness, reverse transitions and cross-component consistency. Reproduce assigned critical cases, disputed outcomes and the section sample. Report unique findings and confirm revised files by digest. |

- [ ] Подготовить три русских шаблона. Каждая проверяемая таблица имеет точную шапку из примера, строку разделителей и непустые ячейки. В ячейках экранировать вертикальную черту как `\|`, в том числе внутри фрагментов кода. HTML-сущность `&#124;` допустима только в обычном тексте. Длинные примеры кода, шаги и пояснения выносить из таблицы под ссылку на номер. В списках разделитель — запятая с пробелом. Пример синтетический, его цифры не переносятся в отчёт.

````text
component-readme.md → README.md
# Пример
[Действия](actions.md) · [Технические наблюдения](technical.md)

| Компонент | Строк | Studio П/Пр/З/Н | Цель Т/Д/И/Р | Агент П/К/Ч/Пб/Н |
| --- | --- | --- | --- | --- |
| demo | 1 | 1/0/0/0 | 1/0/0/0 | 0/0/0/0/1 |

| № | Состояние | Действия | Пояснение |
| --- | --- | --- | --- |
| 01 | Изучено | DEMO-01 | — |
| 02 | Неприменимо | — | У объекта нет команды создания |

```mermaid
flowchart LR
  a["Список"] -->|T01 Выбор| b["Строка выбрана"]
```

actions.md
| ID | Условие | Действие | Результат | Studio | Цель | Агент | Основание | Переход | Связь | Общее действие |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEMO-01 | Есть строка | Выбрать | Видно выделение | Подтверждено | Требуется | Не установлено | E01, A01 | T01 | — | — |

technical.md
| Действия | Наблюдение | Как проверить | Основание | Эффект | Просьбы |
| --- | --- | --- | --- | --- | --- |
| DEMO-01 | Строка выделена | Сверить выделение и имя | E01 | Нет | — |
````

- [ ] В полном шаблоне README добавить версии, область, ограничения, легенду, все строки 01–15 и навигацию между страницами. Матрица служит указателем направлений для каждого действия. При нескольких направлениях указать действие в каждом. В колонке «Действия» допустимы отдельные ID, непрерывные диапазоны (`DEMO-01–03` или `DEMO-01–DEMO-03`) и ключи групп графа. Диапазон через отсутствующий номер недопустим. Для частичной блокировки указать и проверенные, и заблокированные действия, причину и условие продолжения.
- [ ] Связать каждую строку с графом. В `flowchart` поддержать `-->|T01 Выбор|` и `-->|"T02 Выбор (с опцией)"|`, в `stateDiagram-v2` — `Unwired --> Wired : T03 Связать`. Для проверки без смены состояния использовать показанное на пути состояние `a["S01 Настройки"]` или `state "S01 Настройки" as Settings` вместо выдуманной стрелки. Поле «Переход» принимает один ключ T или S, уникальный на рисунках компонента. Несколько строк могут относиться к одному ключу. Ключ S привязать к реальному пути входа в состояние. Обратный переход с иным эффектом показывать отдельно. Служебным стрелкам начала и конца ключ не нужен.
- [ ] В `actions.md` группировать строки по разделам, при необходимости повторять шапку. «Связь» содержит `—` для обязательного действия, один ID обязательного результата для равнозначного способа, точную ссылку на решение владельца для исключения либо предложение для открытого вопроса. Формы решения — `kit decision <имя>`, `docs/intent/<файл>.md#<раздел>`, `LAB-<номер>#<указатель-на-решение>`. Координатор открывает источник, сверяет автора, содержание, версию и область решения. Без подтверждения сохраняет «Требует решения» в целевом объёме.
- [ ] Новую общую операцию описывать один раз. Для SQLite добавить в README таблицу `| Общие действия | Основание | Агент |` с номерами или диапазонами проверенных общих действий, местными доказательствами и ссылкой на исходный раздел рядом. В матрице SQLite использовать эти ID. Граф и техническое описание брать по ссылке. В поле «Агент» писать «По общей строке» только при доказанной применимости к этому поставщику. Иначе указать местную оценку по шкале агента, при недостатке сведений — «Не установлено». Только различия с самостоятельным результатом получают `SQLITE-*`. При сомнении сохранить различие до сверки.
- [ ] «Общее действие» в `actions.md` содержит `—` или прямую ссылку с **ранее выданного** номера на основную строку того же результата. Так сохраняются старые ID при объединении внутри компонента или между компонентами. Оставить исходные условия, локальные доказательства и историю. В текущей версии «Studio», «Цель» и «Связь» совпадают с основной строкой. Оценка агента по умолчанию тоже совпадает. Расхождение между поставщиками допустимо только с местным обоснованием на технической странице. Например, в REST-87 добавление узла-ссылки проверено в LAB-5093, в XSD-82 оно установлено по коду. Сохранить обе оценки для соответствующих версий и условий. Исключить цепочки, циклы и ссылки на себя. Расхождение условий, эффектов или результатов означает отдельный вариант. Прежний номер нельзя удалить или выдать другой возможности.
- [ ] В `technical.md` указывать одну запись для группы с одинаковыми фактами, проверкой, эффектом и связями с просьбами. Допускаются те же диапазоны и локальные ключи, что в матрице. Для ссылочных строк достаточно основной записи. При отличии оценки агента добавить для соответствующего ID или группы наблюдение «Агент — …» с конкретной границей доказательства и местным источником. Для кода использовать ссылки A или K с номером, для испытаний — номер LAB с указанием опыта в тексте. В «Эффект» использовать краткие обозначения из [архитектуры, раздел 1.4](../../studio-capabilities/architecture.md) — «Память пакета», «Внешний эффект», «Хранилище сервера», «Состояние сервера», «Локальный профиль». Возможны несколько значений, отдельно «Нет» для установленного отсутствия эффекта либо «Не установлено». В «Просьбы» перечислить связанные ID из `index.tsv` или `—` при отсутствии связи. Действие без просьбы входит в покрытие на общих основаниях.
- [ ] В `map.md` текущая таблица с шапкой из примера содержит по строке на каталог и строку «Уникальные». Шкалы идут в порядке раздела 2 спецификации. В строке каталога считать все местные ID, включая прежние номера. Для «Уникальные» считать по одной основной строке на результат без повторов общих действий и равнозначных способов. В этой строке указывать только число результатов и прочерки в трёх шкалах. Степень подтверждения у разных поставщиков может различаться. Сверять числа по `actions.md`, при оценке конкретного поставщика читать также его таблицу применимости. Сохранить историческую сводку отдельно.
- [ ] Проверить на бумаге три случая. При запросе «продолжи пилот» навык восстанавливает состояние без новых карточек. При просьбе реализовать команду передаёт вопрос разработке. При неоднозначном поведении сохраняет противоречие. Проверить все относительные ссылки, имена файлов и читаемость образца. Подготовить только `git add -- "$skill"`, сообщение `docs(studio): описать исследование компонентов и работу двух проверяющих`.

## Задача 2. Вертикальная проверка одной страницы

**Файлы задач 2–4** — `scripts/studio-capabilities/map-tools.py` (функция `lint(files)` и ветвь `main()`) и `scripts/studio-capabilities/tests/map-tools.test.mjs`. Переиспользовать `mapFixture(t, rows)`, `run(cwd, ...args)`, `git(dir, ...args)`. Вход `files` — словарь относительных путей и текста проверяемой версии. Выход — код 0 при успехе, 1 и диагностическое сообщение в стандартный поток ошибок при `ValueError`. На каждую правку ниже запускать `studio_map_tests` до и после. Не писать все тесты заранее.

- [ ] Добавить в существующий файл тестов помощник и первый тест. Табличный разделитель генерируется по шапке.

```js
function componentFixture(t) {
  const dir = mapFixture(t, [row("FILES-01", "Поддержано")])
  const folder = join(dir, "components/demo")
  mkdirSync(folder, { recursive: true })
  const table = (names, rows) => [names, names.map(() => "---"), ...rows]
    .map((values) => "| " + values.join(" | ") + " |").join("\n") + "\n"
  const summary = table(["Компонент", "Строк", "Studio П/Пр/З/Н", "Цель Т/Д/И/Р", "Агент П/К/Ч/Пб/Н"],
    [["demo", "1", "1/0/0/0", "1/0/0/0", "0/0/0/0/1"]])
  const matrix = table(["№", "Состояние", "Действия", "Пояснение"], Array.from({ length: 15 }, (_, i) =>
    [String(i + 1).padStart(2, "0"), ...(i === 0 ? ["Изучено", "DEMO-01", "—"] :
      ["Неприменимо", "—", "В примере есть только выбор строки"])]))
  const graph = ["```mermaid", "flowchart LR", "a -->|T01 Выбор| b", "```", ""].join("\n")
  writeFileSync(join(dir, "map.md"), summary + "| Уникальные | 1 | — | — | — |\n")
  writeFileSync(join(folder, "README.md"), summary + "\n" + matrix + "\n" + graph)
  writeFileSync(join(folder, "actions.md"), table(
    ["ID", "Условие", "Действие", "Результат", "Studio", "Цель", "Агент", "Основание", "Переход", "Связь", "Общее действие"],
    [["DEMO-01", "Есть строка", "Выбрать", "Видно выделение", "Подтверждено", "Требуется",
      "Не установлено", "E01, A01", "T01", "—", "—"]]))
  writeFileSync(join(folder, "technical.md"), table(
    ["Действия", "Наблюдение", "Как проверить", "Основание", "Эффект", "Просьбы"],
    [["DEMO-01", "Строка выделена", "Сверить имя", "E01", "Нет", "FILES-01"]]))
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
MATRIX = "№|Состояние|Действия|Пояснение"
TECH = "Действия|Наблюдение|Как проверить|Основание|Эффект|Просьбы"
SHARED = "Общие действия|Основание|Агент"

def table(files, path, header, optional=False):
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
        text = line.rstrip()
        cells = [x.strip() for x in re.split(r"(?<!\\)\|", text[1:-1] if text.endswith("|") else text[1:])]
        if cells == names:
            if not text.endswith("|"):
                raise ValueError(f"{path}:{number}: неверная шапка")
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
    if not rows and not optional:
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
test("missing dimension", t => rejectEdit(t, readme, /.*15 \| Неприменимо.*\n/, "", /матрица/))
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

SOURCE = re.compile(r"\b(?:[AEKNRPFUWC]\d+|LAB-\d+)\b")
AGENT_SOURCE = re.compile(r"\b(?:[AK]\d+|LAB-\d+)\b")
DECISION = re.compile(r"(?:kit decision [a-z0-9][a-z0-9-]*|docs/intent/[\w-]+\.md#[\w-]+|LAB-\d+#[\w-]+)")
EFFECTS = {"Память пакета", "Внешний эффект", "Хранилище сервера", "Состояние сервера", "Локальный профиль"}

def observations(key, evidence):
    # Словари журналов первого пилота. Новые наблюдения имеют префикс E.
    limits = {"REST": {"U": 37, "P": 10, "F": 33, "C": 3}, "XSD": {"R": 16}}
    component = key.split("-")[0]
    found = set()
    for code, first, last in re.findall(r"\b([EFUPRC])(\d+)(?:[–-]\1?(\d+))?\b", evidence):
        start, end = int(first), int(last or first)
        if not 0 < start <= end:
            raise ValueError(f"{key}: неверный диапазон наблюдений")
        if code != "E" and end > limits.get(component, {}).get(code, 0):
            continue
        for number in range(start, end + 1):
            if component == "CHART" and code == "E" and number in {82, 83, 84, 90}:
                continue
            found.add((code, number))
            if len(found) >= 2:
                return found
    if key == "XSD-60" and "[CONN-11][conn]" in evidence:
        found.add(("CONN", 11))
    return found

def has_blocker(text):
    return bool(re.search(r"Причина — \S.+Продолжить — \S", text))

def validate_action(path, row, by_id):
    key, _, _, result, studio, target, agent, evidence, edge, link, shared = row
    if not re.fullmatch(CARD_ID, key) or key in by_id:
        raise ValueError(f"{path}: неверный ID или повтор {key}")
    if any(row[i] not in scale for i, scale in enumerate(SCALES, 4)):
        raise ValueError(f"{path}: {key}: оценка")
    if studio == "Не исследовано":
        raise ValueError(f"{path}: {key}: черновик")
    if studio == "Заблокировано" and not has_blocker(result):
        raise ValueError(f"{path}: {key}: укажите причину и условие")
    seen = observations(key, evidence)
    if not seen and not SOURCE.search(evidence):
        raise ValueError(f"{path}: {key}: нет основания")
    if studio == "Подтверждено" and not seen:
        raise ValueError(f"{path}: {key}: нужно наблюдение Studio")
    if studio == "Противоречие" and len(seen) < 2:
        raise ValueError(f"{path}: {key}: нужны два наблюдения")
    if target == "Покрывается другим способом" and not re.fullmatch(CARD_ID, link):
        raise ValueError(f"{path}: {key}: нужна связь с результатом")
    if target == "Не требуется" and not DECISION.fullmatch(link):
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

- [ ] Для новых записей применять E с номером для наблюдения Studio, A для проверки кода. Для LAB-5150 сохранить исходную нумерацию и разбирать оба типа диапазонов (`E64–66` и `U03–U04`) без вымышленных дублей. Одна запись в разном написании (`E7` и `E07`) считается один раз. Функция ищет до двух разных ссылок, достаточных для формальной проверки. Проверить по журналам каждую ссылку, самостоятельность опытов и сопоставимость условий. Сведения о коде, запрос сервера без результата в Studio и номер задачи сами по себе наблюдение не подтверждают. Для XSD-60 сверить исходную [запись CONN-11](../../studio-capabilities/areas/connections.md) о проверке в Studio. В таблице не менять обозначение `[CONN-11][conn]`.
- [ ] Проверить отдельно подтверждение, противоречие, отсутствие основания и ссылку на решение. Формат блокировки — «Причина — нет образца. Продолжить — получить пакет с данными». Для «Частично» рецензент сверяет описанную границу с исходной записью. Число ссылок само по себе ничего не говорит о противоречии. В REST-117 U03 описывает повтор в том же сеансе, U34 — другой сеанс с новой карточкой. Сохранить оба условия.

```js
test("two observations", t => rejectEdit(t, actions, "Подтверждено | Требуется | Не установлено | E01, A01",
  "Противоречие | Требуется | Не установлено | E01", /два наблюдения/))
test("code is not a second observation", t => rejectEdit(t, actions, "Подтверждено", "Противоречие", /два наблюдения/))
test("technical note requires a citation", t => rejectEdit(t, technical, "E01", "по памяти", /технические/))
test("empty reference", t => rejectEdit(t, actions, "E01, A01", "—", /нет основания/))
test("pending proposal", t => rejectEdit(t, actions, "Требуется", "Требует решения", /связь/))
for (const value of ["A01", "LAB-11", "HTTP403", "UTF8", "W01"]) {
  test("Studio requires an observation " + value, t =>
    rejectEdit(t, actions, "E01, A01", value, /наблюдение Studio|нет основания/))
}
test("a bare issue is not a decision", t => rejectEdit(t, actions,
  /Требуется.*T01 \| —/, "Не требуется | Не установлено | E01 | T01 | LAB-1", /решение/))
test("same observation twice", t => rejectEdit(t, actions,
  /Подтверждено.*A01/, "Противоречие | Требуется | Не установлено | E7, E07", /два наблюдения/))

function change(dir, file, before, after) {
  const path = join(dir, file)
  const text = readFileSync(path, "utf8")
  const updated = text.replace(before, after)
  assert.notEqual(updated, text)
  writeFileSync(path, updated)
}

function checkMap(dir) {
  const result = run(dir, "lint", ".")
  assert.equal(result.status, 0, result.stderr)
}

for (const [key, refs] of [["REST-01", "U03–U04"], ["CHART-01", "E64–66"],
  ["REST-02", "P04, F03, C1"], ["XSD-01", "R1, R2"]]) {
  test("legacy observation identifiers " + refs, t => {
    const dir = componentFixture(t)
    for (const file of [actions, readme, technical]) change(dir, file, /DEMO-01/g, key)
    change(dir, actions, "E01, A01", refs)
    change(dir, actions, "Подтверждено", "Противоречие")
    for (const file of [readme, "map.md"]) change(dir, file, /1\/0\/0\/0 \| 1\//g, "0/1/0/0 | 1/")
    checkMap(dir)
  })
}
for (const link of ["kit decision example", "docs/intent/example.md#scope", "LAB-1#comment-2"]) {
  test("owner decision format " + link, t => {
    const dir = componentFixture(t)
    change(dir, actions, "Требуется", "Не требуется")
    change(dir, actions, "T01 | —", "T01 | " + link)
    for (const file of [readme, "map.md"]) change(dir, file, /1\/0\/0\/0 \| 0\/0\/0\/0\/1/g, "0/0/1/0 | 0/0/0/0/1")
    checkMap(dir)
  })
}
```

- [ ] Добавить по одному примеру для служебных ссылок и рисунков. Сначала проверить нормальную запись, затем отказ при изменении только одного поля. Убедиться в сохранении пустых крайних ячеек и корректном показе `\|` в локальном просмотрщике Markdown.

```js
test("extra final cell", t => rejectEdit(t, actions, "T01 | — | — |", "T01 | — | — ||", /ячейка/))
test("unknown effect", t => rejectEdit(t, technical, "Нет", "Неважно", /технические/))
test("missing request", t => rejectEdit(t, technical, "FILES-01", "FILES-02", /технические/))
test("missing action in matrix", t => rejectEdit(t, readme, "Изучено | DEMO-01 | —",
  "Неприменимо | — | Нет входа", /матрица/))
test("blocked action cannot be studied", t => {
  const dir = componentFixture(t)
  change(dir, actions, "Видно выделение | Подтверждено", "Причина — нет данных. Продолжить — загрузить | Заблокировано")
  assert.match(run(dir, "lint", ".").stderr, /матрица/)
})
test("quoted labels, states and escaped pipes", t => {
  const dir = componentFixture(t)
  change(dir, actions, "Есть строка", "Значение `a\\|b`")
  change(dir, readme, "|T01 Выбор|", '|"T01 Выбор (с опцией)"|')
  checkMap(dir)
  change(dir, readme, /flowchart LR\n[^\n]+/, "stateDiagram-v2\n    A --> B : T01 Выбор")
  checkMap(dir)
  change(dir, readme, "A --> B : T01 Выбор", 'state "S01 Выбор" as B\n    [*] --> B')
  change(dir, actions, "T01", "S01")
  change(dir, technical, "DEMO-01", "S01")
  checkMap(dir)
})
```

- [ ] Добавить разбор списков после `totals`. Разворачивать диапазон по номерам, независимо от порядка строк на странице. Пропущенные номера и чужие ключи отклонять. Не назначать ключ по положению строки.

```python
def references(text, allowed, groups, where):
    result = set()
    for part in text.split(", "):
        if part in groups:
            result.update(groups[part])
        elif part in allowed:
            result.add(part)
        else:
            span = re.fullmatch(r"([A-Z]+-)(\d+)–(?:\1)?(\d+)", part)
            if not span or not 0 < int(span[2]) <= int(span[3]) < int(span[2]) + len(allowed):
                raise ValueError(f"{where}: неверная ссылка {part}")
            result.update(f"{span[1]}{n:02d}" for n in range(int(span[2]), int(span[3]) + 1))
    if not result <= allowed:
        raise ValueError(f"{where}: пропуск в диапазоне {text}")
    return result
```

- [ ] Следующий фрагмент заменяет цикл `for folder in folders` из задачи 2 внутри `lint_components`. Сохранить проверку `allowed` после него. Сначала собрать действия всех компонентов. Затем сверять ссылки, матрицу, технические сведения и сводки. В матрице «Частично» означает изученную часть с явным препятствием для оставшейся. Это обозначение направления не меняет трёх оценок действия. Выражения для графов распознают согласованные формы ключей. Правильность изображения и смысл связи проверять отдельно.

```python
    if not folders:
        return
    requests = {row["id"] for row in index_rows(files["index.tsv"])}
    by_id = {}
    components = {}
    summary = []
    for folder in folders:
        path = f"components/{folder}/actions.md"
        components[folder] = table(files, path, ACTION)
        for row in components[folder]:
            validate_action(path, row, by_id)
    for key, row in by_id.items():
        if row[10] != "—":
            main = by_id.get(row[10])
            if not main or main[10] != "—" or main[4:6] != row[4:6] or main[9] != row[9]:
                raise ValueError(f"{key}: неверная общая связь или расхождение оценок")
        if row[5] == "Покрывается другим способом":
            target = by_id.get(row[9])
            if not target or target[5] != "Требуется" or target[10] != "—":
                raise ValueError(f"{key}: связь ведёт не к самостоятельному действию")
    main_ids = {key for key, row in by_id.items() if row[10] == "—"}
    for folder, rows in components.items():
        prefix = f"components/{folder}/"
        readme = prefix + "README.md"
        ids = {row[0] for row in rows}
        shared = set()
        for names, evidence, agent in table(files, readme, SHARED, optional=True):
            links = references(names, main_ids - ids, {}, f"{readme}: общая связь")
            if links & shared or not observations(rows[0][0], evidence):
                raise ValueError(f"{readme}: повтор или нет местного наблюдения")
            if agent not in (*SCALES[2], "По общей строке"):
                raise ValueError(f"{readme}: неверная оценка применимости")
            if agent != "Не установлено" and not AGENT_SOURCE.search(evidence):
                raise ValueError(f"{readme}: нет местного основания оценки агента")
            shared.update(links)
        groups = {}
        for row in rows:
            groups.setdefault(row[8], set()).add(row[0])
        diagrams = "\n".join(re.findall(r"```mermaid[ \t]*\n(.*?)```", files[readme], re.S))
        keys = re.findall(r'(?:\|\s*"?|-->\s*\w+\s*:\s*"?)(T\d+)\s+', diagrams)
        keys += re.findall(r'(?:\["|state\s+")(S\d+)\s+', diagrams)
        if len(keys) != len(set(keys)) or set(keys) != set(groups):
            raise ValueError(f"{readme}: переходы и состояния")
        matrix = table(files, readme, MATRIX)
        if sorted(row[0] for row in matrix) != [f"{n:02}" for n in range(1, 16)]:
            raise ValueError(f"{readme}: матрица 01–15")
        covered = set()
        for number, state, names, detail in matrix:
            refs = set() if names == "—" else references(names, ids | shared, groups, f"{readme}: матрица {number}")
            covered.update(refs)
            studied = {k for k in refs if by_id[k][4] != "Заблокировано"}
            if ((state == "Изучено" and refs and studied == refs)
                or (state == "Неприменимо" and not refs and detail not in {"-", "—"})
                or (state == "Заблокировано" and not studied and has_blocker(detail))
                or (state == "Частично" and studied and has_blocker(detail))):
                continue
            raise ValueError(f"{readme}: матрица {number}")
        if covered != ids | shared:
            raise ValueError(f"{readme}: матрица не охватывает {sorted((ids | shared) - covered)}")
        tech = prefix + "technical.md"
        noted = set()
        local_agent = set()
        for names, fact, method, evidence, effect, links in table(files, tech, TECH, optional=not ids & main_ids):
            refs = references(names, ids, groups, f"{tech}: технические сведения")
            noted.update(refs)
            if fact.startswith("Агент — "):
                local_agent.update(k for k in refs if by_id[k][6] == "Не установлено" or AGENT_SOURCE.search(evidence))
            if (not SOURCE.search(evidence) or fact in {"-", "—"} or method in {"-", "—"}
                or (effect not in {"Нет", "Не установлено"} and not set(effect.split(", ")) <= EFFECTS)
                or (links != "—" and not set(links.split(", ")) <= requests)):
                raise ValueError(f"{tech}: технические сведения для {names}")
        if (ids & main_ids) - noted:
            raise ValueError(f"{tech}: технические сведения отсутствуют для {sorted((ids & main_ids) - noted)}")
        for row in rows:
            common = row[10]
            if common != "—" and row[6] != by_id[common][6] and (common in ids or row[0] not in local_agent):
                raise ValueError(f"{row[0]}: необоснованное расхождение оценок агента")
        expected = totals(folder, rows)
        if table(files, readme, SUMMARY) != [expected]:
            raise ValueError(f"{readme}: сводка")
        summary.append(expected)
    unique = [by_id[key] for key in main_ids if by_id[key][5] != "Покрывается другим способом"]
    summary.append(["Уникальные", str(len(unique)), "—", "—", "—"])
    if sorted(table(files, "map.md", SUMMARY)) != sorted(summary):
        raise ValueError("map.md: сводка")
```

- [ ] Проверить два способа применения общей операции. Старый ID сохраняется со своей историей. Проверить согласованность оценок и случай с обоснованной разницей по агенту. Новый компонент ссылается на применимое действие в README и добавляет только собственные результаты. Отдельно проверить объединение ранее выданных номеров в одном компоненте в задаче 4.

```js
function twoComponents(t, alias) {
  const dir = componentFixture(t)
  const other = join(dir, "components/other")
  mkdirSync(other)
  for (const name of ["README.md", "actions.md", "technical.md"]) {
    const source = readFileSync(join(dir, "components/demo", name), "utf8")
    writeFileSync(join(other, name), source.replaceAll("DEMO-01", "OTHER-01").replace("demo | 1", "other | 1"))
  }
  const map = join(dir, "map.md")
  writeFileSync(map, readFileSync(map, "utf8") + "| other | 1 | 1/0/0/0 | 1/0/0/0 | 0/0/0/0/1 |\n")
  if (alias) {
    change(dir, "components/other/actions.md", "T01 | — | —", "T01 | — | DEMO-01")
    return dir
  }
  change(dir, "map.md", "Уникальные | 1", "Уникальные | 2")
  change(dir, "components/other/README.md", "OTHER-01", "OTHER-01, DEMO-01")
  change(dir, "components/other/README.md", /$/, "\n| Общие действия | Основание | Агент |\n| --- | --- | --- |\n| DEMO-01 | E02 | Не установлено |\n")
  return dir
}

test("retained alias cannot point to itself", t => {
  const dir = twoComponents(t, true)
  checkMap(dir)
  change(dir, "components/other/actions.md", "DEMO-01", "OTHER-01")
  assert.match(run(dir, "lint", ".").stderr, /связь/)
})
test("unexplained drift in the agent rating fails", t => {
  const dir = twoComponents(t, true)
  change(dir, "components/other/actions.md", "Не установлено", "Частично")
  assert.match(run(dir, "lint", ".").stderr, /расхождение оценок/)
})
test("a supplier may have different documented evidence", t => {
  const dir = twoComponents(t, true)
  change(dir, "components/other/actions.md", "Не установлено", "Реализовано по коду")
  change(dir, "components/other/technical.md", "Строка выделена | Сверить имя | E01",
    "Агент — проверен только путь в коде | Сверить обработчик | A01")
  for (const file of ["components/other/README.md", "map.md"]) {
    change(dir, file, /other .*0\/0\/0\/0\/1/, "other | 1 | 1/0/0/0 | 1/0/0/0 | 0/1/0/0/0")
  }
  checkMap(dir)
})
test("shared support requires evidence for this supplier", t => {
  const dir = twoComponents(t, false)
  change(dir, "components/other/README.md", "E02 | Не установлено", "E02 | По общей строке")
  assert.match(run(dir, "lint", ".").stderr, /местного основания/)
})
test("applicability points to a real operation without copying it", t => {
  const dir = twoComponents(t, false)
  checkMap(dir)
  change(dir, "components/other/README.md", "DEMO-01 | E02", "DEMO-02 | E02")
  assert.match(run(dir, "lint", ".").stderr, /общая связь/)
})
test("an alias does not increase unique totals", t => {
  const dir = twoComponents(t, true)
  change(dir, "map.md", "Уникальные | 1", "Уникальные | 2")
  assert.match(run(dir, "lint", ".").stderr, /сводка/)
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

- [ ] Проверить, что при объединении старый номер остаётся доступен, а уникальная сводка уменьшается. Удаление номера и произвольная перенумерация по-прежнему запрещены. До присвоения постоянных ID объединения кандидатов отражать только в протоколе исследования. Отдельно проверить оба способа записи диапазона и невозможность сослаться на пропущенный номер.

```js
test("merging published actions retains both identifiers", t => {
  const dir = componentFixture(t)
  change(dir, actions, /[^\n]*DEMO-01[^\n]*/, line => line + "\n" + line.replace("DEMO-01", "DEMO-02"))
  change(dir, readme, "DEMO-01", "DEMO-01–02")
  change(dir, technical, "DEMO-01", "DEMO-01–DEMO-02")
  for (const file of [readme, "map.md"]) {
    change(dir, file, /1 \| 1\/0\/0\/0 \| 1\/0\/0\/0 \| 0\/0\/0\/0\/1/g, "2 | 2/0/0/0 | 2/0/0/0 | 0/0/0/0/2")
  }
  change(dir, "map.md", "Уникальные | 1", "Уникальные | 2")
  checkMap(dir)
  git(dir, "init", "-q")
  git(dir, "add", ".")
  git(dir, "-c", "user.name=Map Fixture", "-c", "user.email=map@example.invalid", "commit", "-qm", "base")
  change(dir, actions, /DEMO-02.*T01 \| — \| —/, line => line.slice(0, -1) + "DEMO-01")
  change(dir, "map.md", /Уникальные .*/, "Уникальные | 1 | — | — | — |")
  checkMap(dir)
  git(dir, "add", ".")
  assert.equal(run(dir, "lint", ".", "--staged").status, 0)
  change(dir, technical, "DEMO-01–DEMO-02", "DEMO-01–03")
  assert.match(run(dir, "lint", ".").stderr, /технические/)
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
        content = git("-C", directory, "cat-file", "blob", info.split()[2].decode("ascii")).stdout.decode("utf-8", errors="replace")
        if name == "index.tsv":
            result.update(("request", line.split("\t")[0]) for line in content.splitlines()[1:] if line)
        elif name.endswith("/actions.md"):
            result.add(("format", "components"))
            result.update(("action", row[0]) for row in table({name: content}, name, ACTION))
        else:
            result.update(("action", key) for key in re.findall(r"^\|\s*([A-Z]+-[0-9]+)\s*\|", content, re.M))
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
            current.update(("action", key) for key in re.findall(r"^\|\s*([A-Z]+-[0-9]+)\s*\|", content, re.M))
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
- [ ] Сначала проверить один раздел `chart` в отдельном временном каталоге **вне Git**. Скопировать туда реестр просьб и области. Добавить три страницы только для выбранного раздела, соответствующие ключи графа и сводки по этому фрагменту. В матрице примера явно обозначить границы отрывка. Не использовать результаты отрывка в итоговой сводке. Проверять обычным `lint`, без `--staged`. Смешивать старые страницы с каталогами нельзя даже временно в проверяемой карте.

```sh
preview=$(mktemp -d "$TMPDIR/studio-map-preview.XXXXXXXX")
cp -R "$mapdir/areas" "$mapdir/index.tsv" "$mapdir/families.tsv" "$preview/"
mkdir -p "$preview/components/chart"
# После заполнения трёх страниц и map.md для отрывка
python3 -B "$script/map-tools.py" lint "$preview"
```

- [ ] В этом же каталоге завершить перенос всех трёх карт по разделам. Вводную часть, сводку, графы и ограничения поместить в `README.md`, исходные таблицы в `actions.md`, технические пояснения и способы сверки в `technical.md`. Сохранить 22 схемы `flowchart` и одну `stateDiagram-v2` из XSD, включая переходы между состояниями и условия возврата. Поднять относительные пути на один уровень, перенести определения ссылок к местам использования, исправить якоря и ссылки из полной `map.md`. Номера с ведущими нулями не менять.
- [ ] Сохранить значения исходной колонки доказательств без удаления ссылок. Дополнения и пояснения о смене оценок разместить в `technical.md`. Наблюдения по умолчанию переводить из «Проверено» в «Подтверждено» только после проверки на противоречия. Отдельно разобрать CHART-224/225 и ошибки закрытия. Вынести шесть блокировок CHART-161/164, REST-123/125/126/127 с причинами и условиями. Сохранить пояснения REST-106 и XSD-98 вне таблиц действий. Сопоставить поиск по метке REST-27 и XSD-11, разделить чтение и выделение. Для XSD-134 сверить реальное значение значка с правилом на `3fa850640e`. Не переносить вывод другой ветки на эту версию.
- [ ] Для групп с пробелами в технических данных назвать конкретный неизвестный эффект, подходящую проверку и исходное свидетельство о наблюдаемом поведении. Например, для CHART-299 сослаться на E64–66 и отдельно указать, что именно нужно проверить повторно, если этих данных недостаточно. Не приписывать журналу выводов, которых в нём нет. Одной ссылки на головную карточку для этого недостаточно. Доступные спорные случаи воспроизвести точечно на разрешённом стенде по правилам задачи 6 без запуска новых исследователей. Отложенные до проверки общей части расхождения перечислить явно. Сохранить исторические итоги отдельным блоком. Новую сводку посчитать из таблиц. Проверить полную временную карту командой `python3 -B "$script/map-tools.py" lint "$preview"`. После проверки полноты сопоставить рабочую копию с исходной версией. Одним изменением заменить три плоских файла готовыми каталогами и `map.md`, сохранив все прочие файлы. Старые и новые форматы не коммитить вместе. Проверки на месте, включая сравнение с `HEAD` и индексом, обязательны. После успешного коммита удалить только свой каталог предпросмотра.
- [ ] Проверить из корня копии номера, исходные условия, действия, результаты и основания. В исходных таблицах семь ячеек, в новых одиннадцать. Сохранить исходные обозначения ссылок и доказательства. Программа отклоняет потерю ID и оснований, выводит все изменения первых трёх полей для обязательной сверки. Повторить сверку после привязки общих операций.

```sh
python3 -B - <<'PY'
from pathlib import Path
import re, subprocess
root = Path("docs/studio-capabilities/components")
def rows(text, count, evidence):
    out = {}
    for line in text.splitlines():
        if re.match(r"^\|\s*(CHART|REST|XSD)-\d+\s*\|", line):
            assert line.rstrip().endswith("|"), line[:48]
            cells = [cell.strip() for cell in re.split(r"(?<!\\)\|", line.rstrip()[1:-1])]
            assert len(cells) == count and cells[0] not in out, line[:48]
            out[cells[0]] = (cells[1:4], cells[evidence])
    return out
for slug, n, graphs in [("chart",306,6), ("rest-service",290,11), ("xsd-schemas",255,6)]:
    old = subprocess.check_output(["git","show",f"eddfe8ef55:{root}/{slug}.md"], text=True)
    before = rows(old, 7, 6)
    after = rows((root/slug/"actions.md").read_text(), 11, 7)
    missing = [k for k, (_, value) in before.items() if k not in after or
               not (after[k][1] == value or after[k][1].startswith(value + ", "))]
    assert len(before) == n and not missing, (slug, missing)
    changed = [k for k in before if before[k][0] != after[k][0]]
    print(slug, "сверить условие, действие или результат", changed)
    assert (root/slug/"README.md").read_text().count("```mermaid") >= graphs
    print(slug, len(before), "основания сохранены")
PY
git diff --exit-code "$base" -- "$mapdir/index.tsv" "$mapdir/families.tsv" "$mapdir/areas"
```

- [ ] Ожидается 306 + 290 + 255 сохранённых ID и оснований. Каждый номер из `changed` сверить с оригиналом на `$base` и журналом. Восстановить случайно потерянные условия и наблюдения. Подтвердить у рецензента смысловые изменения, записать причину и привязку к исходному опыту в `technical.md`. Дополнение причины блокировки тоже попадёт в список. Не принимать карту с необъяснёнными правками. При отличиях соседней разработки сравнить эти файлы также с началом собственной работы и подтвердить отсутствие правок от переноса. В исторических реестрах базы по 284 записи, девять страниц областей. Сделать отдельную сверку вложенных ссылок, заголовков и читаемости всех графов в доступном локальном просмотрщике Mermaid. Визуально проверить обратные пути и соответствие ключей строкам. Не использовать публичные сервисы для внутренней документации.
- [ ] Запустить `studio_map_tests`. Подготовить `git add -- "$mapdir/map.md" "$mapdir/components"` в чистой копии и проверить список. Сообщение `docs(studio): перенести три карты с исходными основаниями`. Сохранить идентификатор коммита для сравнения с итогом задачи 8.

## Задача 6. Запуск и возобновление второго пилота

**Вход** — принятый навык и готовая карта после задачи 5. **Выход** — подтверждённые версии среды, состав и дерево из десяти карточек. Для проверки двух маршрутов использовать следующие вызовы навыка.

> $studio-component-map Проведи второй пилот. Общие операции со списком и карточками подключений, SQLite и Куб. Сохрани приоритет действующей волны.

> $studio-component-map Продолжи второй пилот по номеру головной карточки из журнала. Сначала проверь текущие назначения, версии и следующие действия.

- [ ] Перед любым созданием сверить журнал проекта и существующие карточки. Получить актуальные назначения через `kit fleet preview --group mine` и `kit runner-auth list`. Сверить роли с правилами соответствующих навыков. Проверить состояние рабочего места и запреты. На каждой выделенной машине проверить отклик назначенной модели, браузер, вход под своим пользователем, доступ к личной папке, локаль ru-RU и версию Enterprise 7.4.2. Подтвердить доступ к синтетическим данным, справке и корпусу `detailed-test-cases`. Для сопоставимости исходный корпус `67022a473fa2c6389333200bcb4a8aa19e7caa84`. Если версия меняется, задокументировать различия. Не переносить файлы авторизации между исполнителями.
- [ ] Использовать действующий профиль оператора Multica. Назначения брать из фактического списка. Перед изменением проверять точное совпадение имени, модели и проекта, доступность и отсутствие активного задания. Не выводить персональные настройки в отчёт. Выполнить команды установленного клиента из закрытого рабочего каталога внутри `$TMPDIR`.

```sh
mc="$HOME/.local/share/agent-kit/tools/multica-0.10.0"
studio_multica() { "$mc" --profile manual-testing-operator "$@"; }
studio_multica issue search --help
studio_multica agent list --output json | jq '[.[] | {name,status,model,max_concurrent_tasks}]'
studio_multica runtime list --help
studio_multica issue create --help
studio_multica issue assign --help
studio_multica issue runs --help
studio_multica issue rerun-task --help
studio_multica agent create --help
```

- [ ] Подготовить нейтральный текст задания. Он направляет исполнителя к текущему пакету фазы в выделенном ему закрытом месте. Доступ к пакету не должен зависеть от сохранения прежнего рабочего каталога. До раскрытия в карточках, родителях, комментариях и доступных вложениях оставить только нейтральные инструкции, контрольные суммы и отметки готовности. Для каждой выдачи открывать только материалы соответствующей фазы, принимать ответ с её номером. Новый рабочий каталог сам по себе не скрывает обсуждение карточки или историю в браузере.
- [ ] При первом запуске сохранить предыдущие рабочие инструкции трёх свободных `studio-coverage-01…03` вне Git. Убрать из них привязку к LAB-5150, оставить `gpt-6.3-astra`, `ultra`, приватность и одно одновременное задание. Роль и материалы приходят с пакетом фазы. При возобновлении сначала сверить запуски и назначения, не менять работающих агентов и не ждать одновременного освобождения всех троих.
- [ ] При подготовке плана обнаружена только одна среда `antigravity` с выделенным профилем Studio. Проверить парк заново. При отсутствии `studio-coverage-04` создать его на разрешённой свободной среде с `--permission-mode private --model gemini-4-neon-medium --max-concurrent-tasks 1`, без передачи `--thinking-level`. Уровень задаётся моделью. Выделенную среду можно занимать по очереди с прежним исследователем, только если это разрешено, подтверждена её исключительная доступность на время работы, вход под закреплённой учётной записью и разделение данных. Не менять прежнего агента, его доступы и профиль. Не считать лимит одного агента общим ограничением среды. Сверить фактические настройки после создания. При совпадении имени проверить уже существующего агента.
- [ ] До каждой выдачи Gemini проверить готовность именно выбранного профиля, модели, браузера и отдельной тестовой папки. Для действующего профиля проверить отметку `antigravity_ready` не старше 30 минут. При истечении срока обновить её только разрешённым штатным способом, иначе сохранить очередь и указать условие продолжения. Не создавать новые профили, учётные записи или доступы в рамках пилота. Продолжать независимые работы на свободных ресурсах.
- [ ] Восстановить или создать дерево. Головная карточка `Studio component map · Pilot 2` в проекте Loginom AI без назначенного исполнителя, три дочерние `Connections · shared operations`, `SQLite` и `Cube`. У каждой две дочерние `Independent review · Astra` и `Independent review · Gemini`. Не раскрывать заранее перечни возможностей. Переменные ниже получают из проверенных объектов сессии. `project` — ID проекта Loginom AI, `title` — точное название из этого пункта, `parent` — номер фактического родителя, `brief` — относительное имя англоязычного задания, `issue` и `agent` — идентификаторы проверенной карточки и исполнителя. Для корня убрать аргумент `--parent`. Перед созданием каждого потомка проверить `issue children`, после — родителя и отсутствие дубликатов.

```sh
studio_multica issue children "$parent" --output json
studio_multica issue create --project "$project" --parent "$parent" --title "$title" \
  --description-file "$brief" --pr-auto-complete off
studio_multica issue get "$issue"
studio_multica issue runs "$issue" --active --output json
studio_multica issue runs "$issue" --output json
```

- [ ] Сверить дерево через `issue get` и `issue children` на двух уровнях. Распределить по таблице раздела 4 спецификации. Перед каждой выдачей сверить исполнителя, готовность предыдущего результата и отсутствие активного или уже принятого запуска этой фазы. При обрыве команды сначала перечитать историю. Продолжить с первого недостающего результата на тех же десяти карточках.
- [ ] После создания дерева и выбора исполнителя первым заданием в рабочей карточке проверить изоляцию на нейтральных данных. Первый запуск получает пробный пакет. На той же карточке повторить задание с `--fresh` и другим пробным пакетом по инструкции ниже. Убедиться, что исполнитель получил только новый пакет, без прежнего контекста, файлов, подсказок в данных Studio и результатов коллег. Сверить признаки сеанса и каталога. При возобновлении использовать уже подтверждённую пробу для той же среды, профиля и механизма выдачи. Только после успешной пробы передавать материалы исследования.
- [ ] Для каждого исходного назначения использовать `studio_multica issue assign "$issue" --to-id "$agent"` один раз после подготовки пакета. Проверить появление новой записи в `issue runs`. Для следующей фазы с тем же исполнителем в этой карточке выбрать полный ID завершённого запуска `run` с нейтральным заданием и выполнить `studio_multica issue rerun-task "$run" --fresh`. Это повтор конкретного задания от имени исходного исполнителя, даже после переназначения. Не повторять задание со старыми материалами, сменившимся исполнителем или неподтверждённой привязкой к карточке. До повтора заменить пакет текущей фазы. Обычный повтор на той же карточке в первом пилоте сохранял сеанс и каталог.
- [ ] Сопоставить запись нового запуска, исполнителя, фактически полученную фазу, `result.session_id` и `result.work_dir` с предыдущими запусками той же пары «исполнитель и карточка» через `issue runs "$issue" --output json`. Если поля доступны только после завершения, сверить их до зачёта ответа. Сохранить в головной карточке только итог проверки. Если новый контекст не подтверждён или произошло преждевременное раскрытие, не засчитывать независимость. Устранить причину и повторить затронутую фазу в чистом сеансе. Сохранить остальные доказательства и продолжать незатронутые работы. Отдельно учитывать пробные запуски в затратах.
- [ ] При очереди готовых заданий из-за занятости Gemini автоматически добавить `studio-coverage-05`, затем при сохраняющейся очереди `studio-coverage-06` только при наличии **дополнительных** свободных совместимых сред с независимыми разрешёнными профилями, учётными записями Studio и подтверждённой готовностью. Два агента в одной среде с общим профилем не добавляют такой возможности. С одной средой выполнять задания последовательно. Один рецензент Gemini на компонент, дополнительные исполнители берут ещё не выданные компоненты. Записать причину расширения или ожидания в головной карточке.

## Задача 7. Исследование и два независимых заключения

**Вход** — роли и изолированные материалы задачи 6. **Выход** — три сверенных комплекта страниц, перечни, протоколы и два заключения на каждый комплект. Каждая галочка ниже выполняется по каждому компоненту. При длительной работе отмечать в головной карточке текущую фазу по каждому из трёх компонентов. Опрос вести в активной сессии, не создавать автоматизаций.

- [ ] **До независимого обхода** провести нейтральную границу. Общая тема отвечает за список, карточки и взаимодействие разных типов подключений. SQLite отвечает за поведение конкретного поставщика и отличия от общего случая. Не выдавать ожидаемые действия и примеры из таблицы ниже. Неоднозначные случаи исследователи записывают в свои перечни независимо. Это особенно важно для `studio-coverage-01`, который проверяет SQLite и пишет общую карту.
- [ ] Сначала выдать каждой Astra инвентаризацию проверяемого компонента, затем авторского, каждый раз в новом сеансе. Gemini берёт свободное задание. До сдачи перечней доступны только нейтральная матрица, интерфейс, справка и тестовые источники. Запросить состояние, действие, результат, границу и источник. До раскрытия зафиксировать по три перечня с контрольными суммами на компонент, всего девять. Не раскрывать общую часть участнику пересекающихся тем, пока не зафиксированы его независимые перечни по обеим. Не задерживать Куб и уже отделённые специфические проверки SQLite.
- [ ] Свести перечни по состоянию, действию и результату. Отметить авторство, этап первого появления (исходный перечень, сведение, исследование или ревью), решение об объединении и основание каждой перемены. При дроблении сохранять связь с исходной позицией. Сохранить единичные находки и разногласия. По готовности трёх списков передать объединение **только автору** в отдельном сеансе с учётом границы раскрытия. Проверяющие участвовали в составлении программы. Независимы их исходные перечни и последующие ответы до обмена замечаниями. Совпадение карты с этими перечнями не доказывает её полноту.
- [ ] Автор проходит все 15 направлений и каждую доступную значимую границу. Для каждого опыта сохранить начальные условия, шаг, фактический результат, способ повторной сверки, влияние на соседей, отмену и сохранность. Версию Studio и роль указывать в начале журнала, отклонения — рядом с опытом. Для технических наблюдений отделить факты от гипотез.

| Тема | Что обязательно проверить сверх обхода матрицы |
|---|---|
| Общие операции, `connections`, префикс `CONNUI` | Смешанные типы в одном модуле по CONN-22, поиск точной и повторяющейся метки, выбор и фильтрация, включение группировки и возврат, активные и смешанные выделения, переименование, доступ, клон, удаление при наличии потребителя. Проверить, что происходит с другой карточкой и в другом модуле. Сверить с REST-25/27 и XSD-09/11 |
| `sqlite`, префикс `SQLITE` | Режимы в памяти и в файле, допустимые и пустые значения, смена режима туда и обратно, адрес и автоматическая метка, проверка и активация, ссылка и независимость копии. Сверить с CONN-01–09 и фактическим объёмом LAB-5093 |
| `cube`, префикс `CUBE` | Пустая карточка, строки, столбцы, факты, несколько измерений, смена агрегации, проверяемые вручную суммы и итоги, пустые значения и дубли, перестановка и удаление, повторный вход, отчёт и экспорт при доступности. Сверить границу VIEW-08 и LAB-5111 |

- [ ] Эти примеры проверяет координатор **после** фиксации независимых списков. Сначала заморозить результаты Studio. После фиксации выдать только автору исходный код, навыки, карту и отчёты испытаний. Рецензенты получают эти материалы после сдачи обеих частей слепой проверки. Привязать выводы к версии кода и доказанным режимам. Прошедший сценарий одного поставщика не распространять на другой.
- [ ] Сохранить первую полную версию до ревью и численность строк. Координатор независимо от автора заранее выбирает минимум два разных результата на компонент из уже проверенных действий. Для проверки сверки предпочесть позиции из пересечения обоих исходных списков. Если общего набора недостаточно, выбрать результат из списка каждого и отметить применимость для каждого рецензента отдельно. Сохранить отдельно ключ, источники и неизменённый оригинал. Подготовить одну и ту же для обоих перемешанную копию условий, действий и результатов без выбранных действий, подсказок в нумерации, итогов и ссылок. Удаление касается только копии.
- [ ] **Самостоятельный поиск.** В новых сеансах выдать каждому рецензенту только контрольную копию и нейтральные источники. Попросить независимо найти отсутствующие результаты, сочетания настроек и обратные пути. Не выдавать пока даже собственный прежний перечень, число удалений и выводы коллеги. Зафиксировать оба ответа до следующего шага.
- [ ] **Проверка сохранности.** Каждому открыть его собственный запечатанный перечень и ту же копию. Получить отдельный отчёт по утраченным результатам. Зафиксировать оба отчёта, затем раскрыть исходную карту. Координатор сопоставляет результаты по смыслу, а не по тексту. Для каждого рецензента учитывать при сверке только те удаления, которые входили в его исходный перечень. Если таких нет, поставить «нет данных». Удалённые позиции вне его списка оценивать отдельно при свободном поиске. Каждый пропуск разобрать и перепроверить раздел, не заменяя первоначальный результат. Контрольные удаления никогда не засчитывать как новые возможности.
- [ ] Открыть полные материалы обоим проверяющим. Каждый сверяет графы, действия и источники в полном объёме. После исправлений каждый повторно проверяет изменённые и зависящие от них действия. Вести перечень независимых повторов с номером действия, видом риска, исполнителем, наблюдением и источником. Для потери настроек, сохранения, удаления, изменения соседей и неожиданных результатов обязателен хотя бы один повтор другим исследователем. Спорное повторяют оба. Для остального выбрать по примеру из каждого функционального раздела с доступными действиями. Сопоставить покрытие повторов с перечнем рисков до приёмки.
- [ ] Сверить замечания с реальным поведением и требованиями. Получить от автора один набор исправлений за цикл. После двух содержательных циклов описать причину повторения и изменить подход. Технические сбои восстанавливать отдельно, не обнуляя принятые доказательства. Для неразрешимого расхождения указать оба наблюдения. Для внешнего препятствия записать условие продолжения. Изменение полномочий или исключение функции передавать владельцу.
- [ ] Обоим рецензентам подтвердить итоговые контрольные суммы страниц и журнала после проверки изменений. Если при интеграции изменился смысл, снова проверить затронутые позиции. При каждом перерыве сохранять в головной карточке принятые версии, препятствия, состояние проверок и ближайшее действие.

## Задача 8. Интеграция и приёмка

**Вход** — три проверенных комплекта и перенесённые карты. **Выход** — шесть каталогов с общей навигацией, подтверждённая история и архив.

- [ ] Последовательно добавить `connections`, `sqlite`, `cube`. У каждого три страницы и своя строка в общей сводке. Для каждого значимого перехода найти соответствующие строки и убедиться, что рисунок нормально читается в ширине страницы. Проверить прямые и обратные ссылки из навигации. Выявленные пробелы исправить до фиксации.
- [ ] После подтверждения эквивалентности привязать прежние номера REST и XSD к основным `CONNUI-*`, сохранив условия, локальные подтверждения и исходные ссылки. Для SQLite внести проверенные общие ID и основания в таблицу применимости README без новых строк `SQLITE-*` для этих же действий. Отличия и спорные случаи сохранить отдельно. Проверить общий статус цели, местные доказательства оценки агента и единственный учёт результата в строке «Уникальные». Не переносить результат проверки REST-87 на XSD-82. Подтвердить у проверяющих окончательные страницы, включая общие ссылки и смешанную группировку.
- [ ] Сверить решение владельца для каждого «Не требуется». При отсутствии решения оставить «Требует решения» и включить в общий список. По всем шести компонентам проверить матрицы, действующие статусы, примеры и ограничения, оба заключения по каждой новой карте, отсутствие оставленных доступных действий без проверки. Разделить наблюдения LAB-5150 и новые доказательства.
- [ ] Повторить построчную проверку задачи 5, `studio_map_tests` и сравнение исторических файлов. Убедиться, что `git diff --name-only "$base"` затрагивает только согласованные пути. Подготовить `git add -- "$mapdir/map.md" "$mapdir/components"`. Выполнить общие проверки. Сообщение `docs(studio): добавить проверенные карты подключений, SQLite и Куба`.
- [ ] Прикрепить в Multica очищенные перечни, протокол объединения, отчёты и подтверждения точной версии. Проверить контрольные суммы скачанных копий. Если архивирование не удалось, сохранить подтверждённую версию локально и отметить, что перенос доказательств не завершён. Закрывать дочерние карточки после сверки. Удалять только собственные подтверждённые временные материалы, отключать только свои тестовые сервисы и сеансы.

## Задача 9. Разбор и корректировка навыка

**Вход** — временные отметки, версии карт, происхождение действий и протоколы проверок. **Выход** — отчёт `docs/studio-capabilities/component-pilot-2.md`, уточнения навыка по результатам и отметка завершения головной карточки.

- [ ] По каждому компоненту и в целом записать размеры авторского списка, обоих независимых списков, их объединения, первой полной карты перед ревью и принятой карты. Различать новые возможности, дробление, объединение, переоценку и отклонённые замечания. Для каждого этапа отдельно вывести новые результаты и изменение числа строк из-за дробления и объединения. Для неполных данных указать нижние границы и недостающие сведения. Отдельно посчитать подтверждённые уникальные находки Astra и Gemini по совпадающим состояниям, действиям и результатам. Выделить находки, которые существовали до обмена материалами.
- [ ] В LAB-5150 число 466 — сумма первых авторских карт перед ревью. В них ещё не было предварительного объединения трёх перечней. Итог 851 и рост 82,6% оставить историческим ориентиром. Во втором пилоте отдельно измерить, как изменился исходный список автора после объединения и как изменилась первая полная карта после ревью. Обе доли вычислять по формуле `100 × (после − до) / до`. Для нулевой или неизвестной базы долю не выводить. Ни одна из двух долей напрямую не измеряет улучшение относительно 82,6%. Сопоставлять только одинаковые этапы и единицы. Для 845 из 851 сохранить разницу между исторической проверкой и текущими статусами подтверждения и противоречия. Привести локальные и уникальные итоги отдельно от числа новых находок.
- [ ] Считать время от создания до завершения головной карточки и запуски исследователей по `issue runs` всех девяти рабочих карточек, исключить дубли по ID запуска. Сверить с 4 ч 4 мин и 27 запусками первого пилота. Через `issue usage` показать доступные затраты, отдельно запуски без данных, без выдуманных нулей. Вклад координатора не смешивать с исполнителями.
- [ ] Показать отдельно подтверждённые новые пробелы, снятые замечания и ограничения. Для каждого проверяющего показать, сколько контрольных удалений он заметил при свободном поиске из всех и сколько при сверке из доступных по его перечню. Пересечение не суммировать. Отдельно выделить реальные подтверждённые находки за пределами объединённого списка. Приложить список вопросов владельцу с последствиями решений. Для каждого изменения навыка записать пример, причину, уточнение и способ проверки в следующем пилоте. Если полезных изменений нет, оставить навык как есть. Не снижать обязательные гарантии.
- [ ] Повторить проверки изменённых ссылок и трёх сценариев из задачи 1. Сохранить итог, идентификатор коммита карт, ссылки на доказательства и следующий шаг в головной карточке. До закрытия указывать промежуточную длительность. После сверки закрыть головную карточку, взять точное время перехода из `issue timeline`, обновить длительность в отчёте до его коммита.
- [ ] Подготовить только отчёт и изменённые файлы навыка. Сообщение `docs(studio): подвести итоги второго пилота и уточнить методику`. Завершить проверку `bun run secrets range "$base" HEAD`, `git diff --check "$base" HEAD` и `git status --short --branch`. Идентификатор итогового коммита и ссылку на отчёт записать в журнале проекта. Не сливать ветку и не начинать следующую волну.

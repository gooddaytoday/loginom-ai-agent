import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const tool = fileURLToPath(new URL("../map-tools.py", import.meta.url))
const header = "id\tarea\tstatus\tpriority\tfail_count\tpr\tsha\tregression_sha\tprev_status\tissue_id\tdefect_class"
const tracker = "https://tracker.example.invalid/lab/issues/"
const run = (cwd, ...args) => spawnSync("python3", [tool, ...args], { cwd, encoding: "utf8" })

function temporaryDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), "map-tools-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("migrate preserves ordered cards and evidence from the source map", (t) => {
  const dir = temporaryDirectory(t)
  const source = join(dir, "map.md")
  const merge = "0123456789abcdef0123456789abcdef01234567"
  const candidate = "123456789abcdef0123456789abcdef012345678"
  writeFileSync(source, `# Карта возможностей Loginom Studio

## Хранилище

### FILES-01 — Скопировать файл

| Поле | Результат |
| --- | --- |
| Статус | **Принято**. Приоритет **2** — операция хранилища. |
| Учёт | [PR №1709](https://github.com/example/example/pull/1709), SHA кандидата \`${candidate}\`. [LAB-3152](${tracker}LAB-3152#evidence) — независимая приёмка PASS. SHA слияния в \`studio-capabilities\` — \`${merge}\`. Отказов приёмки — 0. |

### Остальные операции

Приоритет **2** относится к операциям файлового менеджера.

| ID и просьба | Условия | Результат | Статус | Источник |
| --- | --- | --- | --- | --- |
| **FILES-02**. Посмотреть файл | Условия | Успех | **Поддержано** | [Справка](../../help.md) |

## Совместная работа

[Карточка, протокол и ограничения][col-issue]

### Действия с отдельным участником или общими настройками

Для строк ниже статус **Не проверено**, зачтённых попыток CLI — 0.

| ID и просьба | Условия | Критерий | Источник |
| --- | --- | --- | --- |
| **COL-11**. Дай ссылку | Условие | Результат | [Цель][col-intent] |

[col-issue]: ${tracker}unknown
[col-intent]: ../intent.md

## Администрирование

[Цель][col-intent] · [LAB-3230][adm-issue]

| ID и просьба | Условия | Статус и приоритет | Источник |
| --- | --- | --- | --- |
| **ADM-01**. Проверь право | Условие | **В очереди**, 2 | [Цель][col-intent] |

[adm-issue]: ${tracker}unknown-reference
`)
  const out = join(dir, "result")
  const result = run(dir, "migrate", source, out)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(join(out, "index.tsv"), "utf8").trimEnd().split("\n"), [
    header,
    `FILES-01\tstorage\tПринято\t2\t0\t1709\t${merge}\t-\t-\tLAB-3152\t-`,
    "FILES-02\tstorage\tПоддержано\t2\t0\t-\t-\t-\t-\t-\t-",
    "COL-11\tcollaboration\tНе проверено\t-\t0\t-\t-\t-\t-\t-\t-",
    "ADM-01\tadministration\tВ очереди\t2\t0\t-\t-\t-\t-\t-\t-",
  ])
  const storage = readFileSync(join(out, "areas/storage.md"), "utf8")
  const collaboration = readFileSync(join(out, "areas/collaboration.md"), "utf8")
  const admin = readFileSync(join(out, "areas/administration.md"), "utf8")
  assert.ok(storage.includes(candidate))
  assert.ok(storage.includes("LAB-3152 — независимая приёмка PASS"))
  assert.ok(storage.includes("[Справка](../../../help.md)"))
  assert.ok(collaboration.includes("Карточка, протокол и ограничения"))
  assert.ok(admin.includes("[col-intent]: ../../intent.md"))
  assert.match(admin, /· LAB-3230/)
  assert.ok(![storage, collaboration, admin].join("\n").includes(tracker))
})

function mapFixture(t, rows, areaText = rows.map((row) => `## ${row.split("\t")[0]}`).join("\n")) {
  const dir = temporaryDirectory(t)
  mkdirSync(join(dir, "areas"))
  writeIndex(dir, rows)
  writeFileSync(join(dir, "areas/storage.md"), `# Хранилище\n\n${areaText}\n`)
  return dir
}

function writeIndex(dir, rows) {
  writeFileSync(join(dir, "index.tsv"), [header, ...rows, ""].join("\n"))
}

const row = (id, status, { area = "storage", priority = "2", failCount = "0", pr = "-", sha = "-", regressionSha = "-",
  prevStatus = "-", issue = "-", defect = "-" } = {}) =>
  [id, area, status, priority, failCount, pr, sha, regressionSha, prevStatus, issue, defect].join("\t")

test("lint validates the TSV and the exact card in its area", (t) => {
  const valid = row("FILES-01", "Поддержано")
  const clean = run(process.cwd(), "lint", mapFixture(t, [valid]))
  assert.equal(clean.status, 0, clean.stderr)
  const rejects = [
    [[valid, valid], undefined, /duplicate ID.*FILES-01/],
    [[row("FILES-01", "Ожидает")], undefined, /invalid status/],
    [[valid.replace(/^FILES-01\tstorage/, "FILES-01\toutside")], undefined, /invalid area/],
    [[row("FILES-01", "Принято", { failCount: "-1" })], undefined, /invalid fail_count/],
    [[row("FILES-01", "Принято", { sha: "abc" })], undefined, /invalid sha/],
    [[row("FILES-01", "Принято", { regressionSha: "abcdef" })], undefined, /invalid regression_sha/],
    [[row("FILES-01", "Отложено", { defect: "OTHER_DEFECT" })], undefined, /invalid defect_class/],
    [[valid], "## FILES-010", /missing FILES-01 in areas\/storage.md/],
    [[valid + "\t-"], undefined, /expected 11 columns/],
  ]
  for (const [rows, areaText, diagnostic] of rejects) {
    const result = run(process.cwd(), "lint", mapFixture(t, rows, areaText))
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, diagnostic)
  }
})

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
  checkMap(dir)
  change(dir, file, before, after)
  const result = run(dir, "lint", ".")
  assert.equal(result.status, 1)
  assert.match(result.stderr, reason)
}

test("component action requires evidence", (t) => {
  rejectEdit(t, "components/demo/actions.md", "E01, A01", "", /actions.md.*пустая/)
})

test("component tables inside fenced code do not count", (t) => {
  const dir = componentFixture(t)
  const path = join(dir, "components/demo/technical.md")
  const table = readFileSync(path, "utf8")
  for (const [opening, closing] of [
    ["```markdown", "```"],
    ["   ~~~~ markdown\n~~~\n````", "  ~~~~~  "],
    ["```markdown", ""],
  ]) {
    const example = opening + "\n" + table + closing + "\n"
    writeFileSync(path, example)
    const rejected = run(dir, "lint", ".")
    assert.equal(rejected.status, 1)
    assert.match(rejected.stderr, /technical.md.*нет таблицы/)
    if (closing) {
      writeFileSync(path, example + "\n" + table)
      const clean = run(dir, "lint", ".")
      assert.equal(clean.status, 0, clean.stderr)
    }
  }
})

test("component requires the technical page", (t) => {
  const dir = componentFixture(t)
  const path = join(dir, "components/demo/technical.md")
  renameSync(path, join(dir, "detached.md"))
  const result = run(dir, "lint", ".")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /technical.md.*нет страницы/)
})

for (const name of ["components/demo/fourth.md", "components/demo.md"]) {
  test("rejects extra component path " + name, t => {
    const dir = componentFixture(t)
    git(dir, "init", "-q")
    writeFileSync(join(dir, name), "# Лишняя страница\n")
    git(dir, "add", ".")
    for (const flags of [[], ["--staged"]]) {
      const result = run(dir, "lint", ".", ...flags)
      assert.equal(result.status, 1)
      assert.match(result.stderr, /лишний файл/)
    }
  })
}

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

for (const [key, refs] of [["REST-01", "U03–U04"], ["CHART-01", "E64–66"], ["REST-02", "P04, F03, C1"], ["XSD-01", "R1, R2"]]) {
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

test("historical XSD observation from the connections area", t => {
  const dir = componentFixture(t)
  for (const file of [actions, readme, technical]) change(dir, file, /DEMO-01/g, "XSD-60")
  change(dir, actions, "E01, A01", "[CONN-11][conn]")
  checkMap(dir)
})

test("source-only chart notes do not confirm Studio", t => {
  const dir = componentFixture(t)
  for (const file of [actions, readme, technical]) change(dir, file, /DEMO-01/g, "CHART-01")
  change(dir, actions, "E01, A01", "E82–84, E90")
  assert.match(run(dir, "lint", ".").stderr, /наблюдение Studio/)
})

test("alternative refers to an existing required action", t => rejectEdit(t, actions,
  /Требуется(.*T01) \| —/, "Покрывается другим способом$1 | DEMO-99", /связь/))

test("technical fact requires content", t => rejectEdit(t, technical, "Строка выделена", "—", /технические/))

test("an alias can use the main technical note", t => {
  const dir = twoComponents(t, true)
  writeFileSync(join(dir, "components/other/technical.md"), "# Технические сведения\n")
  checkMap(dir)
})

test("every primary action needs technical evidence", t => {
  const dir = componentFixture(t)
  change(dir, actions, /[^\n]*DEMO-01[^\n]*/, line => line + "\n" + line.replace("DEMO-01", "DEMO-02").replace("Есть строка", "Есть вторая строка"))
  change(dir, readme, "Изучено | DEMO-01", "Изучено | T01")
  assert.match(run(dir, "lint", ".").stderr, /технические сведения отсутствуют для.*DEMO-02/)
})

test("a partial dimension includes studied and blocked actions", t => rejectEdit(t, readme,
  "Изучено | DEMO-01 | —", "Частично | DEMO-01 | Причина — нет данных. Продолжить — загрузить", /матрица 01/))

test("numeric ranges use IDs and allow multiple actions per transition", t => {
  const dir = componentFixture(t)
  change(dir, actions, /[^\n]*DEMO-01[^\n]*/, line => line.replace("DEMO-01", "DEMO-02").replace("Есть строка", "Есть вторая строка") + "\n" + line)
  change(dir, readme, "Изучено | DEMO-01", "Изучено | DEMO-01–02")
  change(dir, technical, "DEMO-01", "T01")
  for (const file of [readme, "map.md"]) {
    change(dir, file, "demo | 1 | 1/0/0/0 | 1/0/0/0 | 0/0/0/0/1", "demo | 2 | 2/0/0/0 | 2/0/0/0 | 0/0/0/0/2")
  }
  change(dir, "map.md", "Уникальные | 1", "Уникальные | 2")
  checkMap(dir)
  change(dir, actions, "DEMO-02", "DEMO-03")
  assert.match(run(dir, "lint", ".").stderr, /матрица 01.*диапазоне/)
})

test("extra initial cell", t => rejectEdit(t, actions, "| DEMO-01", "|| DEMO-01", /ячейка/))

test("shared applicability requires a local E observation", t => {
  const dir = twoComponents(t, false)
  for (const page of ["actions.md", "README.md", "technical.md"]) {
    change(dir, "components/other/" + page, "OTHER-01", "REST-01")
  }
  checkMap(dir)
  change(dir, "components/other/README.md", "DEMO-01 | E02", "DEMO-01 | U03")
  const result = run(dir, "lint", ".")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /нет местного наблюдения/)
})

test("a Mermaid comment cannot supply a visible transition", t => rejectEdit(t, readme,
  "a -->|T01 Выбор| b", "    %% a -->|T01 Выбор| b", /переходы/))

test("lint rejects private tracker URLs anywhere in the map without printing the address", (t) => {
  const dir = mapFixture(t, [row("FILES-01", "Поддержано")])
  mkdirSync(join(dir, "evidence"))
  const notes = join(dir, "evidence", "notes.txt")
  for (const address of [
    `${tracker}LAB-1`,
    "https://tracker.example.invalid/lab/issues",
    "https://tracker.example.invalid/lab/squads/sample",
    "https://tracker.example.invalid/lab%2Fissues/LAB-1",
  ]) {
    writeFileSync(notes, `See [tracker](${address})`)
    const result = run(dir, "lint", dir)
    assert.equal(result.status, 1, address)
    assert.match(result.stderr, /evidence\/notes.txt: private tracker URL/)
    assert.ok(!result.stderr.includes(address))
  }
  writeFileSync(notes, "See https://tracker.example.invalid/lab/issues.")
  const bare = run(dir, "lint", dir)
  assert.equal(bare.status, 1, bare.stderr)
  assert.match(bare.stderr, /evidence\/notes.txt: private tracker URL/)

  writeFileSync(notes, "See https://docs.example.invalid/lab/issues-guide")
  const clean = run(dir, "lint", dir)
  assert.equal(clean.status, 0, clean.stderr)
})

function git(dir, ...args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

test("lint --staged checks the whole map from the index during partial staging", (t) => {
  const dir = mapFixture(t, [row("FILES-01", "Поддержано")])
  git(dir, "init", "-q")
  git(dir, "add", "--", "index.tsv", "areas")
  const area = join(dir, "areas/storage.md")
  writeFileSync(area, `## FILES-01\n${tracker}LAB-1\n`)
  const stagedClean = run(dir, "lint", ".", "--staged")
  assert.equal(stagedClean.status, 0, stagedClean.stderr)

  git(dir, "add", "--", "areas/storage.md")
  writeFileSync(area, "## FILES-01\n")
  const stagedBad = run(dir, "lint", ".", "--staged")
  assert.equal(stagedBad.status, 1, stagedBad.stderr)
  assert.match(stagedBad.stderr, /areas\/storage.md: private tracker URL/)
})

function commitFixture(dir) {
  git(dir, "init", "-q")
  git(dir, "add", ".")
  git(dir, "-c", "user.name=Map Fixture", "-c", "user.email=map@example.invalid", "commit", "-qm", "base")
}

test("preserves committed IDs and reads only staged component content", (t) => {
  const dir = componentFixture(t)
  const path = join(dir, actions)
  writeFileSync(path, readFileSync(path, "utf8").replace("| DEMO-01 |", "|DEMO-01|"))
  commitFixture(dir)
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

test("merging published actions retains both identifiers", t => {
  const dir = componentFixture(t)
  change(dir, actions, /[^\n]*DEMO-01[^\n]*/, line => line + "\n" + line.replace("DEMO-01", "DEMO-02").replace("Есть строка", "Есть вторая строка"))
  change(dir, readme, "DEMO-01", "DEMO-01–02")
  change(dir, technical, "DEMO-01", "DEMO-01–DEMO-02")
  for (const file of [readme, "map.md"]) {
    change(dir, file, /1 \| 1\/0\/0\/0 \| 1\/0\/0\/0 \| 0\/0\/0\/0\/1/g, "2 | 2/0/0/0 | 2/0/0/0 | 0/0/0/0/2")
  }
  change(dir, "map.md", "Уникальные | 1", "Уникальные | 2")
  checkMap(dir)
  commitFixture(dir)
  change(dir, actions, /DEMO-02.*T01 \| — \| —/, line => line.slice(0, -1) + "DEMO-01")
  change(dir, "map.md", /Уникальные .*/, "Уникальные | 1 | — | — | — |")
  checkMap(dir)
  git(dir, "add", ".")
  assert.equal(run(dir, "lint", ".", "--staged").status, 0)
  change(dir, technical, "DEMO-01–DEMO-02", "DEMO-01–03")
  assert.match(run(dir, "lint", ".").stderr, /технические/)
})

test("rejects rollback to a flat page in both modes", t => {
  const dir = componentFixture(t)
  commitFixture(dir)
  renameSync(join(dir, "components/demo"), join(dir, "removed"))
  writeFileSync(join(dir, "components/demo.md"), "| DEMO-01 | Старая строка |\n")
  git(dir, "add", "components")
  for (const flags of [[], ["--staged"]]) {
    assert.match(run(dir, "lint", ".", ...flags).stderr, /возврат к плоскому формату/)
  }
})

test("a nested map retains previous requests", (t) => {
  const root = temporaryDirectory(t)
  const dir = join(root, "docs/studio-capabilities")
  mkdirSync(join(dir, "areas"), { recursive: true })
  writeIndex(dir, [row("FILES-01", "Поддержано"), row("FILES-02", "Поддержано")])
  writeFileSync(join(dir, "areas/storage.md"), "## FILES-01\n## FILES-02\n")
  commitFixture(root)
  writeIndex(dir, [row("FILES-02", "Поддержано")])
  git(root, "add", "docs")
  assert.match(run(root, "lint", dir, "--staged").stderr, /утрачен FILES-01/)
})

test("nested lint uses the map repository and the index selected by its hook", t => {
  const root = temporaryDirectory(t)
  const dir = join(root, "docs/map")
  mkdirSync(join(dir, "areas"), { recursive: true })
  writeIndex(dir, [row("FILES-01", "Поддержано")])
  writeFileSync(join(dir, "areas/storage.md"), "## FILES-01\n")
  commitFixture(root)
  writeIndex(dir, [])
  git(root, "add", "docs")
  const alternate = join(root, ".git", "fixture-index")
  writeFileSync(alternate, readFileSync(join(root, ".git", "index")))
  git(root, "read-tree", "HEAD")

  const outside = temporaryDirectory(t)
  git(outside, "init", "-q")
  for (const source of [root, outside]) {
    const env = { ...process.env, GIT_DIR: join(source, ".git"), GIT_INDEX_FILE: alternate }
    for (const flags of [[], ["--staged"]]) {
      const result = spawnSync("python3", [tool, "lint", dir, ...flags], { cwd: outside, env, encoding: "utf8" })
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /утрачен FILES-01/)
    }
  }
})

test("lint refuses a broken history reference", t => {
  const dir = componentFixture(t)
  commitFixture(dir)
  const ref = git(dir, "symbolic-ref", "HEAD")
  writeFileSync(join(dir, ".git", ref), "broken\n")
  for (const flags of [[], ["--staged"]]) {
    assert.equal(run(dir, "lint", ".", ...flags).status, 1)
  }
})

test("migration preserves old action rows and ignores mentions in prose", t => {
  const dir = componentFixture(t)
  const flat = join(dir, "components/chart.md")
  renameSync(join(dir, "components/demo"), join(dir, "draft"))
  writeFileSync(flat, "Связано с DEMO-02.\n| DEMO-01 | Выбор |\n")
  commitFixture(dir)
  rmSync(flat)
  renameSync(join(dir, "draft"), join(dir, "components/demo"))
  checkMap(dir)
  for (const file of [readme, actions, technical]) change(dir, file, "DEMO-01", "DEMO-02")
  assert.match(run(dir, "lint", ".").stderr, /утрачен DEMO-01/)
})

test("staged history survives removal of the working map directory", t => {
  const root = temporaryDirectory(t)
  const dir = join(root, "docs/map")
  mkdirSync(join(dir, "areas"), { recursive: true })
  writeIndex(dir, [row("FILES-01", "Поддержано")])
  writeFileSync(join(dir, "areas/storage.md"), "## FILES-01\n")
  commitFixture(root)
  renameSync(join(root, "docs"), join(root, "moved"))
  for (const cwd of [root, process.cwd()]) {
    const result = run(cwd, "lint", dir, "--staged")
    assert.equal(result.status, 0, result.stderr)
  }
})

test("summary reports counts by status and priority as JSON", (t) => {
  const dir = mapFixture(t, [
    row("FILES-01", "Поддержано"),
    row("FILES-02", "Поддержано", { priority: "1" }),
    row("FILES-03", "Не проверено", { priority: "-" }),
  ])
  const result = run(dir, "summary", dir)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    status: { "Поддержано": 2, "Не проверено": 1 },
    priority: { "-": 1, 1: 1, 2: 1 },
  })
})

test("next stops on a data-loss defect before the candidate pipeline and regression defects", (t) => {
  const gap = row("FILES-01", "Подтверждённый пробел", { priority: "1" })
  const regression = row("FILES-02", "Подтверждённый пробел", { prevStatus: "REGRESSION_DEFECT" })
  const candidate = row("FILES-03", "Кандидат", { pr: "1709", sha: "abcdef0123" })
  const stop = row("FILES-04", "Отложено", { defect: "DEFECT_DATA_LOSS" })
  for (const [rows, expected] of [
    [[gap, regression, candidate, stop], { action: "OWNER_STOP_DEFECT", row_id: "FILES-04" }],
    [[gap, regression, candidate], { action: "CANDIDATE_PIPELINE", row_id: "FILES-03" }],
    [[gap, regression], { action: "FIX_REGRESSION_DEFECT", row_id: "FILES-02" }],
  ]) {
    const result = run(process.cwd(), "next", mapFixture(t, rows))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
})

test("next orders P1 gaps, P1 research, P2 gaps and P2 research", (t) => {
  const queued2 = row("FILES-01", "В очереди")
  const gap2 = row("FILES-02", "Подтверждённый пробел")
  const queued1 = row("FILES-03", "В очереди", { priority: "1" })
  const gap1 = row("FILES-04", "Подтверждённый пробел", { priority: "1" })
  const desktop = row("FILES-05", "Не проверено", { priority: "1" })
  const system = row("SYS-01", "Отложено", { priority: "1", defect: "DEFECT_SYSTEM" })
  for (const [rows, expected] of [
    [[queued2, gap2, queued1, gap1], { action: "IMPLEMENT_GAP", row_id: "FILES-04" }],
    [[queued2, gap2, queued1], { action: "RESEARCH_QUEUED_P1", area: "storage" }],
    [[queued2, gap2], { action: "IMPLEMENT_GAP", row_id: "FILES-02" }],
    [[queued2], { action: "RESEARCH_QUEUED_P2", area: "storage" }],
    [[], { action: "IDLE" }],
  ]) {
    const dir = mapFixture(t, [desktop, system, ...rows], "## FILES-05 — Нужен Desktop\n## FILES-04 — Сравни с Desktop")
    const result = run(dir, "next", dir)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
})

test("P1 candidates retain each row and area in priority class and index order", (t) => {
  const scenario = { area: "scenario-canvas", priority: "1" }
  const variables = { area: "variables", priority: "1" }
  const dir = mapFixture(t, [
    row("VAR-17", "В очереди", variables),
    row("SCN-04", "Подтверждённый пробел", scenario),
    row("SCN-03", "Кандидат", scenario),
    row("VAR-05", "Подтверждённый пробел", variables),
    row("SCN-25", "В очереди", scenario),
    row("FILES-01", "Кандидат"),
    row("SCN-22", "Не проверено", scenario),
  ])
  const result = run(dir, "next", dir, "--p1-candidates")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { action: "P1_CANDIDATES", rows: [
    { row_id: "SCN-03", area: "scenario-canvas", action: "CANDIDATE_PIPELINE" },
    { row_id: "SCN-04", area: "scenario-canvas", action: "IMPLEMENT_GAP" },
    { row_id: "VAR-05", area: "variables", action: "IMPLEMENT_GAP" },
    { row_id: "VAR-17", area: "variables", action: "RESEARCH_QUEUED_P1" },
    { row_id: "SCN-25", area: "scenario-canvas", action: "RESEARCH_QUEUED_P1" },
  ] })
})

test("P1 waiting for the owner lets a residual regression start", (t) => {
  const scn = row("SCN-03", "Кандидат", { priority: "1", area: "scenario-canvas" })
  const mod = row("MOD-05", "Принято", { area: "packages-modules" })
  const dir = mapFixture(t, [scn, mod])
  const expected = { action: "OPEN_LINEAR_REGRESSION", rows: ["MOD-05"] }

  const paused = run(dir, "next", dir, "--p1-candidates", "--waiting-p1", "SCN-03")
  assert.equal(paused.status, 0, paused.stderr)
  assert.deepEqual(JSON.parse(paused.stdout), expected)

  const busy = run(dir, "next", dir, "--p1-candidates")
  assert.equal(busy.status, 0, busy.stderr)
  assert.deepEqual(JSON.parse(busy.stdout), { action: "P1_CANDIDATES", rows: [
    { row_id: "SCN-03", area: "scenario-canvas", action: "CANDIDATE_PIPELINE" },
  ] })

  writeIndex(dir, [scn, mod, row("VAR-05", "Подтверждённый пробел", { priority: "1", area: "variables" })])
  const both = run(dir, "next", dir, "--p1-candidates", "--waiting-p1", "SCN-03", "--waiting-p1", "VAR-05")
  assert.equal(both.status, 0, both.stderr)
  assert.deepEqual(JSON.parse(both.stdout), expected)
})

test("P1 selection honours stops across the map and finishes regression before going idle", (t) => {
  const candidate = row("SCN-03", "Кандидат", { priority: "1", area: "scenario-canvas" })
  const stop = row("FILES-10", "Отложено", { defect: "DEFECT_DATA_LOSS" })
  const repair = row("FILES-11", "Подтверждённый пробел", { prevStatus: "REGRESSION_DEFECT" })
  const p2Gap = row("FILES-12", "Подтверждённый пробел")
  const pending = Array.from({ length: 5 }, (_, i) => row(`FILES-0${i + 1}`, "Принято"))
  for (const [rows, expected] of [
    [[candidate, ...pending, repair, stop], { action: "OWNER_STOP_DEFECT", row_id: "FILES-10" }],
    [[candidate, ...pending, repair], { action: "FIX_REGRESSION_DEFECT", row_id: "FILES-11" }],
    [[candidate, ...pending], { action: "OPEN_LINEAR_REGRESSION", rows: ["FILES-01", "FILES-02", "FILES-03", "FILES-04", "FILES-05"] }],
    [[p2Gap, pending[0]], { action: "OPEN_LINEAR_REGRESSION", rows: ["FILES-01"] }],
    [[p2Gap], { action: "IDLE" }],
  ]) {
    const dir = mapFixture(t, rows)
    const result = run(dir, "next", dir, "--p1-candidates")
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
})

test("P1 selection completes acceptance of a regression repair before opening a new round", (t) => {
  const pendingIDs = ["FILES-01", "FILES-02", "FILES-03", "FILES-04", "FILES-05"]
  const pending = pendingIDs.map((id) => row(id, "Принято"))
  const dir = mapFixture(t, pending)
  for (const [status, expected] of [
    ["Подтверждённый пробел", { action: "FIX_REGRESSION_DEFECT", row_id: "FILES-06" }],
    ["Кандидат", { action: "CANDIDATE_PIPELINE", row_id: "FILES-06" }],
    ["Принято", { action: "OPEN_LINEAR_REGRESSION", rows: [...pendingIDs, "FILES-06"] }],
  ]) {
    writeIndex(dir, [...pending, row("FILES-06", status, { priority: "2", prevStatus: "REGRESSION_DEFECT" })])
    const result = run(dir, "next", dir, "--p1-candidates")
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
})

test("next opens regression at five pending acceptances or when other work is exhausted", (t) => {
  const pending = Array.from({ length: 5 }, (_, i) => row(`FILES-0${i + 1}`, "Принято"))
  const checked = row("FILES-06", "Принято", { regressionSha: "abcdef0123", defect: "DEFECT_DATA_LOSS" })
  const gap = row("FILES-07", "Подтверждённый пробел", { priority: "1" })
  for (const [rows, expected] of [
    [[gap, ...pending, checked], {
      action: "OPEN_LINEAR_REGRESSION", rows: ["FILES-01", "FILES-02", "FILES-03", "FILES-04", "FILES-05", "FILES-06"],
    }],
    [[...pending.slice(0, 4), checked, gap], { action: "IMPLEMENT_GAP", row_id: "FILES-07" }],
    [[pending[0], checked], { action: "OPEN_LINEAR_REGRESSION", rows: ["FILES-01", "FILES-06"] }],
    [[checked], { action: "IDLE" }],
  ]) {
    const dir = mapFixture(t, rows)
    const result = run(dir, "next", dir)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
})

test("next uses the map repository merge as the exact regression cutoff from another directory", (t) => {
  const dir = mapFixture(t, [])
  const outside = temporaryDirectory(t)
  git(dir, "init", "-q")
  git(dir, "config", "user.name", "Map Fixture")
  git(dir, "config", "user.email", "map@example.invalid")
  const tree = git(dir, "write-tree")
  const commit = (title, ...parents) => git(dir, "commit-tree", tree, "-m", title, ...parents.flatMap((id) => ["-p", id]))
  const base = commit("base")
  const delivered = commit("delivered through a second parent", base)
  const teamPassed = commit("passed regression without delivery to loginom", base)
  const team = commit("waiting for regression and delivery", teamPassed)
  const cutoff = commit("merge into loginom", base, delivered)
  const inbound = commit("merge from loginom into the team branch", team, cutoff)
  git(dir, "update-ref", "refs/remotes/origin/loginom", cutoff)
  git(dir, "update-ref", "HEAD", inbound)
  writeIndex(dir, [
    row("FILES-01", "Принято", { sha: delivered }),
    row("FILES-04", "Принято", { sha: teamPassed, regressionSha: teamPassed }),
    row("FILES-02", "Принято", { sha: team }),
    row("FILES-03", "Принято", { sha: cutoff }),
  ])
  for (const [args, expected] of [
    [["--last-loginom-merge-sha", cutoff], ["FILES-04", "FILES-02"]],
    [[], ["FILES-04", "FILES-02"]],
    [["--last-loginom-merge-sha", base], ["FILES-01", "FILES-04", "FILES-02", "FILES-03"]],
  ]) {
    const result = run(outside, "next", dir, ...args)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { action: "OPEN_LINEAR_REGRESSION", rows: expected })
  }
  const unknown = run(outside, "next", dir, "--last-loginom-merge-sha", "1234567890")
  assert.equal(unknown.status, 1, unknown.stderr)
  assert.match(unknown.stderr, /unknown loginom merge SHA/)

  writeIndex(dir, [
    row("FILES-01", "Принято", { sha: delivered }),
    row("FILES-04", "Принято", { sha: teamPassed, regressionSha: teamPassed }),
  ])
  const idle = run(outside, "next", dir)
  assert.equal(idle.status, 0, idle.stderr)
  assert.deepEqual(JSON.parse(idle.stdout), { action: "IDLE" })

  writeIndex(dir, [row("FILES-01", "Принято", { sha: "1234567890" })])
  for (const loginom of [cutoff, base]) {
    git(dir, "update-ref", "refs/remotes/origin/loginom", loginom)
    const unknownCard = run(outside, "next", dir)
    assert.equal(unknownCard.status, 1, unknownCard.stderr)
    assert.equal(unknownCard.stdout, "")
    assert.match(unknownCard.stderr, /cannot verify accepted commit for FILES-01/)
  }
  writeIndex(dir, [row("FILES-01", "Принято", { sha: delivered })])
  const noMerge = run(outside, "next", dir)
  assert.equal(noMerge.status, 0, noMerge.stderr)
  assert.deepEqual(JSON.parse(noMerge.stdout), { action: "OPEN_LINEAR_REGRESSION", rows: ["FILES-01"] })
})

test("next refuses to select a regression when origin/loginom is missing", (t) => {
  const dir = mapFixture(t, [])
  git(dir, "init", "-q")
  const accepted = git(dir, "-c", "user.name=Map Fixture", "-c", "user.email=map@example.invalid",
    "commit-tree", git(dir, "write-tree"), "-m", "accepted")
  writeIndex(dir, [row("FILES-01", "Принято", { sha: accepted })])

  const result = run(dir, "next", dir)
  assert.equal(result.status, 1, result.stderr)
  assert.equal(result.stdout, "")
  assert.match(result.stderr, /cannot resolve origin\/loginom/)
})

test("lint --frozen rejects lost Phase 5 IDs and brand-new local shared-action aliases", (t) => {
  const frozen = twoComponents(t, false)
  const revised = twoComponents(t, false)
  assert.equal(run(revised, "lint", ".", "--frozen", frozen).status, 0)

  // A brand-new Phase 9 ID must not alias a shared action; it belongs in README applicability.
  change(revised, "components/other/actions.md", /[^\n]*OTHER-01[^\n]*/,
    line => line + "\n" + line.replace("OTHER-01", "OTHER-02").replace(/T01 \| — \| —/, "T01 | — | DEMO-01"))
  change(revised, "components/other/README.md", "OTHER-01, DEMO-01", "OTHER-01–02, DEMO-01")
  for (const file of ["components/other/README.md", "map.md"]) {
    change(revised, file, "other | 1 | 1/0/0/0 | 1/0/0/0 | 0/0/0/0/1", "other | 2 | 2/0/0/0 | 2/0/0/0 | 0/0/0/0/2")
  }
  const newAlias = run(revised, "lint", ".", "--frozen", frozen)
  assert.equal(newAlias.status, 1)
  assert.match(newAlias.stderr, /OTHER-02: новый локальный дубль общего действия DEMO-01/)

  // An already-frozen Phase 5 ID may still be linked via Общее действие without failing --frozen.
  const linkedFrozen = twoComponents(t, true)
  assert.equal(run(linkedFrozen, "lint", ".", "--frozen", frozen).status, 0)

  // Dropping a frozen Phase 5 ID that was never committed to Git still fails with --frozen.
  const dropped = twoComponents(t, false)
  for (const page of ["README.md", "actions.md", "technical.md"]) {
    change(dropped, "components/other/" + page, "OTHER-01", "OTHER-99")
  }
  const lost = run(dropped, "lint", ".", "--frozen", frozen)
  assert.equal(lost.status, 1)
  assert.match(lost.stderr, /action: утрачен OTHER-01/)

  // Fail closed when --frozen points to a missing or empty directory.
  const empty = temporaryDirectory(t)
  assert.equal(run(frozen, "lint", ".", "--frozen", join(empty, "missing")).status, 1)
  assert.equal(run(frozen, "lint", ".", "--frozen", empty).status, 1)
})

test("lint rejects boilerplate wrappers, synthetic E9xxx codes, duplicate triples, and concatenated technical rows", (t) => {
  rejectEdit(t, actions, "E01, A01", "E01, E9011, A01", /черновой код E9xxx/)
  rejectEdit(t, actions, "Есть строка", "Исходное состояние «Row exists»", /черновая обёртка текста/)
  rejectEdit(t, technical, "Строка выделена", "Наблюдение Studio «Row selected»", /технические сведения/)
  rejectEdit(t, technical, "Строка выделена", "Есть строка. Видно выделение", /склейка условия и результата/)
  rejectEdit(t, technical, "Сверить имя", "Выбрать.", /повтор действия в способе проверки/)
  rejectEdit(t, technical, "Строка выделена", "На этапе 8 проверить выделение", /служебная пометка или черновой маркер/)
  rejectEdit(t, readme, "| 01 | Изучено | DEMO-01 | — |", "| 01 | Изучено | DEMO-01 | TODO уточнить |", /служебная пометка или черновой маркер/)

  const dir = componentFixture(t)
  change(dir, actions, /[^\n]*DEMO-01[^\n]*/, line => line + "\n" + line.replace("DEMO-01", "DEMO-02"))
  change(dir, readme, "Изучено | DEMO-01", "Изучено | DEMO-01–02")
  change(dir, technical, "DEMO-01", "DEMO-01–02")
  for (const file of [readme, "map.md"]) {
    change(dir, file, /1 \| 1\/0\/0\/0 \| 1\/0\/0\/0 \| 0\/0\/0\/0\/1/g, "2 | 2/0/0/0 | 2/0/0/0 | 0/0/0/0/2")
  }
  change(dir, "map.md", "Уникальные | 1", "Уникальные | 2")
  const dup = run(dir, "lint", ".")
  assert.equal(dup.status, 1)
  assert.match(dup.stderr, /DEMO-02: дубль текста с DEMO-01/)
})

function domPassportBlock({
  stand = "- **Стенд и локаль:** русская Studio 7.4.2 Enterprise, политика пароля выключена.",
  controls = "| Диалог примера | Поле имени | `edtName` / `bg.TextField` | Чтение из `getValue()`, ввод с `focus` + `Tab` |",
  mechanics = "- **Гонки и побочные эффекты:** после «Отмены» локальный файл не удаляется.",
} = {}) {
  return [
    "## Паспорт DOM / ExtJS (Studio 7.4.2)",
    "",
    "### Конфигурация стенда и политики",
    "",
    stand,
    "",
    "### Контролы и селекторы",
    "",
    "| Область / диалог | Контрол / назначение | data-tid / ExtJS-класс | Механика чтения и изменения |",
    "| --- | --- | --- | --- |",
    controls,
    "",
    "### Опасные механики, гонки и побочные эффекты автоматизации",
    "",
    mechanics,
    "",
  ].join("\n")
}

test("lint validates v3 DOM/ExtJS passport when present or required via --require-dom-passport", (t) => {
  // Legacy component without DOM passport still passes default lint.
  const legacy = componentFixture(t)
  checkMap(legacy)

  // Requiring DOM passport fails closed when section is missing or component name is unknown.
  const missingPassport = run(legacy, "lint", ".", "--require-dom-passport", "demo")
  assert.equal(missingPassport.status, 1)
  assert.match(missingPassport.stderr, /отсутствует раздел «Паспорт DOM \/ ExtJS»/)

  const unknownComp = run(legacy, "lint", ".", "--require-dom-passport", "nonexistent")
  assert.equal(unknownComp.status, 1)
  assert.match(unknownComp.stderr, /неизвестный компонент.*nonexistent/)

  // Valid DOM passport passes both default lint and --require-dom-passport (component and all).
  const v3 = componentFixture(t)
  writeFileSync(join(v3, technical), domPassportBlock() + "\n" + readFileSync(join(v3, technical), "utf8"))
  checkMap(v3)
  assert.equal(run(v3, "lint", ".", "--require-dom-passport", "demo").status, 0)
  assert.equal(run(v3, "lint", ".", "--require-dom-passport", "all").status, 0)

  // Malformed DOM passport is rejected automatically even without --require-dom-passport.
  for (const [override, pattern] of [
    [{ stand: "—" }, /Конфигурация стенда и политики/],
    [{ controls: "| Диалог примера | Поле имени | — | Ввод текста |" }, /Паспорт DOM \/ ExtJS.*заглушка/],
    [{ mechanics: "" }, /Опасные механики/],
  ]) {
    const broken = componentFixture(t)
    writeFileSync(join(broken, technical), domPassportBlock(override) + "\n" + readFileSync(join(broken, technical), "utf8"))
    const res = run(broken, "lint", ".")
    assert.equal(res.status, 1, JSON.stringify(override))
    assert.match(res.stderr, pattern)
  }

  // Missing Контролы и селекторы subsection or table inside DOM passport fails.
  const noControls = componentFixture(t)
  writeFileSync(
    join(noControls, technical),
    "## Паспорт DOM / ExtJS\n\n### Конфигурация стенда и политики\n\n- Studio 7.4.2.\n\n### Опасные механики\n\n- Нет.\n\n"
      + readFileSync(join(noControls, technical), "utf8"),
  )
  const noControlsRes = run(noControls, "lint", ".")
  assert.equal(noControlsRes.status, 1)
  assert.match(noControlsRes.stderr, /отсутствует подраздел «Контролы и селекторы»/)

  const noTable = componentFixture(t)
  writeFileSync(
    join(noTable, technical),
    "## Паспорт DOM / ExtJS\n\n### Конфигурация стенда и политики\n\n- Studio 7.4.2.\n\n### Контролы и селекторы\n\nТекст без таблицы.\n\n### Опасные механики\n\n- Нет.\n\n"
      + readFileSync(join(noTable, technical), "utf8"),
  )
  const noTableRes = run(noTable, "lint", ".")
  assert.equal(noTableRes.status, 1)
  assert.match(noTableRes.stderr, /нет таблицы Область \/ диалог/)
})

test("lint requires A/K/LAB evidence for non-unknown Agent ratings and validates internal component anchors", (t) => {
  // Agent rating other than Не установлено requires A*, K*, or LAB-* in Основание.
  const noAgentSrc = componentFixture(t)
  change(noAgentSrc, actions, "Не установлено | E01, A01", "Подтверждённый пробел | E01")
  for (const file of [readme, "map.md"]) {
    change(noAgentSrc, file, "0/0/0/0/1", "0/0/0/1/0")
  }
  const missingSrc = run(noAgentSrc, "lint", ".")
  assert.equal(missingSrc.status, 1)
  assert.match(missingSrc.stderr, /DEMO-01: нет основания оценки агента/)

  // Valid A/K/LAB citation passes.
  change(noAgentSrc, actions, "Подтверждённый пробел | E01", "Подтверждённый пробел | E01, A02")
  checkMap(noAgentSrc)

  // Internal .md link and #anchor resolution inside component pages.
  const badAnchor = componentFixture(t)
  writeFileSync(join(badAnchor, technical), "# Технические наблюдения\n\n## Паспорт DOM / ExtJS (Studio 7.4.2)\n\n"
    + domPassportBlock().split("\n").slice(2).join("\n")
    + "\n## `data_tid`\n\n## _Курсив_ и Output_Connection\n\n"
    + readFileSync(join(badAnchor, technical), "utf8"))
  writeFileSync(
    join(badAnchor, readme),
    "[Паспорт](technical.md#паспорт-dom--extjs-studio-742) · [Поле `data_tid`](technical.md#data_tid) · [`Output_Connection`](technical.md#курсив-и-output_connection) · `[код](missing.md#none)`\n\n"
      + readFileSync(join(badAnchor, readme), "utf8"),
  )
  checkMap(badAnchor)

  change(badAnchor, readme, "#паспорт-dom--extjs-studio-742", "#несуществующий-якорь")
  const anchorErr = run(badAnchor, "lint", ".")
  assert.equal(anchorErr.status, 1)
  assert.match(anchorErr.stderr, /битая ссылка или якорь/)

  // Code-formatted link labels must still be validated.
  change(badAnchor, readme, "#несуществующий-якорь", "#паспорт-dom--extjs-studio-742")
  checkMap(badAnchor)
  change(badAnchor, readme, "[`Output_Connection`](technical.md#курсив-и-output_connection)", "[`missing`](missing.md#none)")
  const codeLinkErr = run(badAnchor, "lint", ".")
  assert.equal(codeLinkErr.status, 1)
  assert.match(codeLinkErr.stderr, /битая ссылка или якорь.*missing\.md#none/)

  // Reference-style links ([label][ref], [ref][], [ref]) must also resolve and validate destinations.
  change(badAnchor, readme, "[`missing`](missing.md#none)", "[`Output_Connection`](technical.md#курсив-и-output_connection)")
  writeFileSync(
    join(badAnchor, readme),
    readFileSync(join(badAnchor, readme), "utf8")
      + "\n\nСм. [Паспорт][tech-pass], [tech-pass][], [tech-pass] и `[код][broken-ref]`.\n\n"
      + "[tech-pass]: technical.md#паспорт-dom--extjs-studio-742\n",
  )
  checkMap(badAnchor)

  change(badAnchor, readme, "[tech-pass]: technical.md#паспорт-dom--extjs-studio-742", "[tech-pass]: missing.md#none")
  const refFileErr = run(badAnchor, "lint", ".")
  assert.equal(refFileErr.status, 1)
  assert.match(refFileErr.stderr, /битая ссылка или якорь.*missing\.md#none/)

  change(badAnchor, readme, "[tech-pass]: missing.md#none", "[tech-pass]: technical.md#нет-такого")
  const refAnchorErr = run(badAnchor, "lint", ".")
  assert.equal(refAnchorErr.status, 1)
  assert.match(refAnchorErr.stderr, /битая ссылка или якорь.*technical\.md#нет-такого/)
})

test("summary --components reports per-component coverage, DOM passport validity, code_only_ids, and deduplicated totals", (t) => {
  const dir = twoComponents(t, true)
  writeFileSync(join(dir, technical), domPassportBlock() + "\n" + readFileSync(join(dir, technical), "utf8"))
  change(
    dir,
    actions,
    /[^\n]*DEMO-01[^\n]*/,
    [
      "| DEMO-01 | Есть строка | Выбрать | Видно выделение | Подтверждено | Требуется | Подтверждено | E01, A01 | T01 | — | — |",
      "| DEMO-02 | Есть фильтр | Применить | Список отфильтрован | Подтверждено | Требуется | Реализовано по коду | E02, K01 | T01 | — | — |",
      "| DEMO-03 | Есть список | Сортировать | Порядок изменён | Подтверждено | Требуется | Частично | E03, A02 | T01 | — | — |",
      "| DEMO-04 | Есть кнопка | Сбросить | Выделение снято | Подтверждено | Покрывается другим способом | Подтверждённый пробел | E04, A03 | T01 | DEMO-01 | — |",
      "| DEMO-05 | Есть подсказка | Навести | Показан текст | Подтверждено | Не требуется | Не установлено | E05 | T01 | kit decision example | — |",
    ].join("\n"),
  )
  change(
    dir,
    "components/other/actions.md",
    /[^\n]*OTHER-01[^\n]*/,
    [
      "| OTHER-01 | Есть строка | Выбрать | Видно выделение | Подтверждено | Требуется | Подтверждено | E01, A01 | T01 | — | DEMO-01 |",
      "| OTHER-02 | Спорная кнопка | Открыть | Открыт диалог | Подтверждено | Требует решения | Подтверждённый пробел | E02, A01 | T01 | Открытый вопрос | — |",
      "| OTHER-03 | Новая опция | Проверить | Состояние видно | Подтверждено | Требуется | Не установлено | E03 | T01 | — | — |",
    ].join("\n"),
  )

  const expected = {
    components: {
      demo: {
        rows: 5,
        target_required: 3,
        target_uncovered: 1,
        needs_decision: 0,
        tested: 1,
        code_only: 1,
        implemented: 2,
        partial: 1,
        gap: 1,
        unknown: 1,
        has_dom_passport: true,
        code_only_ids: [{ id: "DEMO-02", result: "Список отфильтрован", evidence: "E02, K01" }],
      },
      other: {
        rows: 3,
        target_required: 2,
        target_uncovered: 1,
        needs_decision: 1,
        tested: 1,
        code_only: 0,
        implemented: 1,
        partial: 0,
        gap: 1,
        unknown: 1,
        has_dom_passport: false,
        code_only_ids: [],
      },
    },
    totals: {
      components: 2,
      rows: 8,
      unique_actions: 6,
      target_required: 5,
      target_uncovered: 2,
      needs_decision: 1,
      tested: 2,
      code_only: 1,
      implemented: 3,
      partial: 1,
      gap: 2,
      unknown: 2,
      with_dom_passport: 1,
    },
  }

  const result = run(dir, "summary", "--components", dir)
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout)
  assert.deepEqual(parsed, expected)
  assert.equal("ready_for_dev" in parsed.components.demo, false)
  assert.equal("ready_for_dev" in parsed.components.other, false)
  assert.equal("ready_for_dev" in parsed.totals, false)

  // Ordinary summary without --components keeps the legacy index.tsv JSON format.
  const plain = run(dir, "summary", dir)
  assert.equal(plain.status, 0, plain.stderr)
  assert.deepEqual(JSON.parse(plain.stdout), {
    status: { "Поддержано": 1 },
    priority: { 2: 1 },
  })

  // Malformed or empty DOM passport heading must report has_dom_passport: false.
  const otherTech = join(dir, "components/other/technical.md")
  const baseOtherTech = readFileSync(otherTech, "utf8")
  for (const broken of [
    "## Паспорт DOM / ExtJS\n\n" + baseOtherTech,
    domPassportBlock({ controls: "| Диалог примера | Поле имени | — | Ввод текста |" }) + "\n" + baseOtherTech,
  ]) {
    writeFileSync(otherTech, broken)
    const malformed = run(dir, "summary", "--components", dir)
    assert.equal(malformed.status, 0, malformed.stderr)
    const malformedParsed = JSON.parse(malformed.stdout)
    assert.equal(malformedParsed.components.other.has_dom_passport, false)
    assert.equal(malformedParsed.totals.with_dom_passport, 1)
  }

  // Missing technical.md also reports has_dom_passport: false.
  rmSync(otherTech)
  const missingTech = run(dir, "summary", "--components", dir)
  assert.equal(missingTech.status, 0, missingTech.stderr)
  assert.equal(JSON.parse(missingTech.stdout).components.other.has_dom_passport, false)

  // summary --components works even without index.tsv in the map directory.
  rmSync(join(dir, "index.tsv"))
  const withoutIndex = run(dir, "summary", "--components", dir)
  assert.equal(withoutIndex.status, 0, withoutIndex.stderr)
  assert.deepEqual(JSON.parse(withoutIndex.stdout), expected)

  // Covered component with leftover non-target gap/unknown rows must report target_uncovered === 0.
  change(dir, actions, "| DEMO-03 | Есть список | Сортировать | Порядок изменён | Подтверждено | Требуется | Частично |",
    "| DEMO-03 | Есть список | Сортировать | Порядок изменён | Подтверждено | Требуется | Подтверждено |")
  const covered = JSON.parse(run(dir, "summary", "--components", dir).stdout)
  assert.equal(covered.components.demo.target_uncovered, 0)
  assert.equal(covered.components.demo.gap, 1)
  assert.equal(covered.components.demo.unknown, 1)
})

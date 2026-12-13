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

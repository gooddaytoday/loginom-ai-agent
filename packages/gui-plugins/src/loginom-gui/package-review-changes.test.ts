import { expect, test } from "bun:test"
import { packageReviewPlanMarker, type PackageReviewReport } from "@loginom-ai-agent/loginom-agent/package-review"
import type { SessionMessageInfo, SessionMessageToolStateCompleted } from "@opencode/client/promise"
import { $ } from "bun"
import { Option } from "effect"
import { fileURLToPath } from "node:url"
import { guid } from "../../../loginom-agent/test/fixture/collapsed-package"
import { decodePackageChanges, latestChanges, nodeRows, type PackageChanges } from "./package-changes-data"
import { cutRows, reviewChanges, sameSettings, splitRows } from "./package-review-changes"
import { buildReviewSubmission, chooseApproach, initialReviewSelectionState, reviewOutcome, reviewRounds } from "./package-review-machine"

const session = { id: "ses_sales", key: "sidecar\nses_sales", directory: "/repo" }

const publisher = fileURLToPath(new URL("../../../loginom-agent/test/fixture/package-review.ts", import.meta.url))

const turn = (id: string, metadata: SessionMessageToolStateCompleted["metadata"]) => ({
  id,
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created: 1, completed: 2 },
  content: [
    {
      type: "tool",
      id: `${id}-save`,
      name: "loginom_dock_action_run",
      time: { created: 1, ran: 1, completed: 2 },
      state: { status: "completed", input: {}, content: [{ type: "text", text: "Save complete" }], metadata },
    },
  ],
}) satisfies SessionMessageInfo

/** The record of a real pair of packages. A process of its own, as for the page tests: the archives need no DOM around. */
const published = async (scenario: string, turnID: string) => {
  const reply = await $`${process.execPath} ${publisher} ${scenario} ${session.id} ${turnID}`.json()

  return {
    record: reply.metadata.loginomPackageChanges,
    message: turn(turnID, reply.metadata),
    changes: Option.getOrThrow(decodePackageChanges(reply.metadata)).loginomPackageChanges,
  }
}

const [first, second, renamed, rewired, expanded] = await Promise.all([
  published("changes", "msg_first"),
  published("collapsed", "msg_second"),
  published("union", "msg_third"),
  published("ports", "msg_fourth"),
  published("expanded", "msg_fifth"),
])

const finding = (id: string, ...guids: string[]) => ({
  id,
  category: "error",
  severity: "high",
  title: id,
  evidence: "Итог расходится с выгрузкой.",
  nodes: guids.map((guid) => ({ label: guid, guid })),
  approaches: [{ id: "fix", label: "Исправить", description: "Исправить расчёт." }],
}) satisfies PackageReviewReport["findings"][number]

/** A part of «Навести порядок в схеме», with the steps of the collapsed package by name. */
const offer = (id: "tidy-scheme" | "group-blocks", ...steps: Parameters<typeof guid>[0][]) => ({
  ...finding(id, ...steps.map(guid)),
  category: id === "tidy-scheme" ? "readability" : "structure",
  kind: "note",
  group: "reading",
}) satisfies PackageReviewReport["findings"][number]

/** The agent names the account's own folder `/user`; the comparison has its real name, `/analyst`. */
const reviewed = (...findings: PackageReviewReport["findings"]) => ({
  version: 1,
  packagePath: "/user/Продажи.lgp",
  packageName: "Продажи.lgp",
  summary: "Проверен весь пакет.",
  inspectedIn: "headless-browser",
  exportsPresent: [],
  findings,
}) satisfies PackageReviewReport

const report = reviewed(finding("filter", "filter"))

/** Everything that the card offers by itself, and with `chosen` also what waits there for the person. */
const sent = (id: string, { turnID = "msg_review", from = report, chosen = [] }: { turnID?: string; from?: PackageReviewReport; chosen?: string[] } = {}) => {
  const state = from.findings.reduce(
    (state, finding) => (chosen.includes(finding.id) ? chooseApproach(state, finding, "fix") : state),
    initialReviewSelectionState(from),
  )

  return {
    id,
    type: "user",
    time: { created: 1 },
    text: "Исправить",
    metadata: { [packageReviewPlanMarker]: buildReviewSubmission(from, turnID, state).plan },
  } satisfies SessionMessageInfo
}

const review = { turnID: "msg_review", report }

const asked = (id: string) => ({ id, type: "user", time: { created: 1 }, text: "Поправь ещё подпись" }) satisfies SessionMessageInfo

test("the comparison of a fix is found although the review names the account's folder in its own way", () => {
  const found = reviewChanges(session, [sent("msg_fix"), first.message], review)

  expect(first.changes.originalPath).toBe("/analyst/Продажи.lgp")
  expect(found.review).toEqual(first.changes)
  // The copy's card under that turn and the diagram opened from here keep one state of the actions.
  expect(found.key).toBe(latestChanges(session, [first.message]).key)
  expect(found.key).toBe(JSON.stringify(["sidecar\nses_sales", "/repo", "msg_first", "msg_first-save", "9".repeat(64)]))
})

test("a further fix in the same copy has the latest comparison, and an undone one gives the place back", () => {
  const messages = [sent("msg_fix"), first.message, sent("msg_again"), second.message]

  expect(reviewChanges(session, messages, review).review).toEqual(second.changes)
  expect(reviewChanges(session, messages, review, "msg_again").review).toEqual(first.changes)
  expect(reviewChanges(session, messages, review, "msg_fix").review).toBeUndefined()
})

test("only a comparison of this package in the turns of this review's fixes counts", () => {
  const other = turn("msg_second", { loginomPackageChanges: { ...second.record, originalPath: "/analyst/Склад.lgp" } })

  expect(reviewChanges(session, [sent("msg_fix"), first.message, other], review).review).toEqual(first.changes)
  expect(reviewChanges(session, [sent("msg_fix"), first.message, asked("msg_ask"), second.message], review).review).toEqual(first.changes)
  expect(reviewChanges(session, [sent("msg_fix", { turnID: "msg_earlier" }), first.message], review).review).toBeUndefined()
  // A conversation that goes on from a copy of this one has cards of its own.
  expect(reviewChanges({ ...session, id: "ses_fork" }, [sent("msg_fix"), first.message], review).review).toBeUndefined()
  expect(reviewChanges(session, [sent("msg_fix"), turn("msg_first", {})], review)).toEqual({ review: undefined, unchanged: false, deferred: false, copyPath: undefined, apart: new Set<string>(), apartAgain: new Set<string>() })
})

test("a comparison is not the latest word when a later save has no edit any more or was not compared", () => {
  const equal = turn("msg_equal", { loginomPackageUnchanged: true })
  const skipped = turn("msg_skipped", { loginomCopyReviewDeferred: true })

  expect(reviewChanges(session, [sent("msg_fix"), first.message, equal], review)).toMatchObject({ unchanged: true, deferred: false })
  expect(reviewChanges(session, [sent("msg_fix"), equal, first.message], review).review).toEqual(first.changes)
  const later = reviewChanges(session, [sent("msg_fix"), first.message, skipped], review)
  expect([later.review, later.deferred]).toEqual([first.changes, true])
})

/** The labels of the rows by the place each of them gets on the review's card. */
function split(changes: PackageChanges, findings: PackageReviewReport["findings"], ...chosen: string[]) {
  return splitWith(changes, findings, chosen, [])
}

function splitWith(changes: PackageChanges, findings: PackageReviewReport["findings"], chosen: string[], failed: string[]) {
  const from = reviewed(...findings)
  const rows = nodeRows(changes, (key) => key)
  const outcome = reviewOutcome(reviewRounds([sent("msg_fix", { from, chosen })], "msg_review"))
  const items = outcome.items.map((entry) => (failed.includes(entry.item.findingId) ? { ...entry, status: "failed" as const } : entry))
  const parts = splitRows(rows, changes, from, { ...outcome, items })
  const placed = [...parts.findings.values()].flat()

  // No row of the copy's card is lost, and none is told again below the findings.
  expect(new Set([...placed, ...parts.offer, ...parts.rest])).toEqual(new Set(rows))
  expect([...new Set(placed), ...parts.offer, ...parts.rest]).toHaveLength(rows.length)
  const labels = (rows: typeof parts.rest) => rows.map((row) => row.label)

  return {
    findings: Object.fromEntries([...parts.findings].map(([id, rows]) => [id, labels(rows)])),
    offer: labels(parts.offer),
    rest: labels(parts.rest),
  }
}

// Live 2026-12-28: the new nodes of a finding that was fixed stood under another one, which did not work out, because the
// import they were joined to was a node of that one.
test("a finding that did not work out has the changed settings of its nodes only, not a new node or link beside them", () => {
  expect(splitWith(first.changes, [finding("dates", "filter"), finding("source", "import")], [], ["dates", "source"])).toEqual({
    // The filter only got its rows from the new node.
    findings: { dates: [], source: ["Импорт продаж"] },
    offer: [],
    rest: ["Проверка пустых значений", "Промежуточная выгрузка", "Фильтр по дате", "Выручка по регионам"],
  })
  expect(splitWith(rewired.changes, [finding("dates", "filter")], [], ["dates"])).toEqual({
    findings: { dates: [] }, offer: [], rest: ["Фильтр по дате", "Выручка по регионам"],
  })
})

test("a finding has the changes of its nodes and the new node beside them, and the rest is a list of its own", () => {
  expect(split(first.changes, [finding("dates", "filter"), finding("source", "import", "filter"), finding("totals", "report")])).toEqual({
    findings: {
      dates: ["Проверка пустых значений", "Фильтр по дате"],
      source: ["Импорт продаж", "Проверка пустых значений", "Фильтр по дате"],
      // Its nodes were compared and are the same: that is an answer too.
      totals: [],
    },
    offer: [],
    rest: ["Промежуточная выгрузка", "Выручка по регионам"],
  })
  // A node that was there before is not taken along by a new link to it.
  expect(split(rewired.changes, [finding("dates", "filter")])).toEqual({
    findings: { dates: ["Фильтр по дате"] }, offer: [], rest: ["Выручка по регионам"],
  })
})

test("a changed formula is of its finding however the review writes the GUID, and a submodel of the offer is of none", () => {
  const formula = finding("formula", `{${guid("Сумма").toUpperCase()}}`)
  // «Продажи» feeds the new submodel now, and nothing of its own has changed.
  const source = finding("source", guid("Продажи"))
  const blocks = offer("group-blocks", "Сумма", "Отбор", "Проверка")

  expect(split(second.changes, [formula, source, blocks], "group-blocks")).toEqual({
    findings: { formula: ["Сумма"], source: [] },
    offer: ["Подготовка продаж"],
    rest: [],
  })
  expect(split(second.changes, [source, blocks])).toEqual({ findings: { source: [] }, offer: [], rest: ["Подготовка продаж", "Сумма"] })
  // The offer speaks of new submodels, not of one that was taken apart.
  expect(split(expanded.changes, [source, blocks], "group-blocks")).toEqual({ findings: { source: [] }, offer: [], rest: ["Сумма", "Подготовка продаж"] })
})

test("a submodel that a fix itself made is of the finding that names its steps", () => {
  expect(split(second.changes, [finding("repeated", guid("Отбор"), guid("Проверка"))])).toEqual({
    findings: { repeated: ["Подготовка продаж"] },
    offer: [],
    rest: ["Сумма"],
  })
})

test("a new name alone is told by the offer that gave it, and any other change of the node is not", () => {
  const [{ guid: node }] = nodeRows(renamed.changes, (key) => key)
  const names = { ...offer("tidy-scheme"), nodes: [{ label: "Все товарные строки", guid: node }] }

  expect(split(renamed.changes, [finding("dates", "filter"), names], "tidy-scheme")).toMatchObject({ offer: ["Товарные строки"], rest: [] })
  expect(split(renamed.changes, [finding("dates", "filter"), names])).toMatchObject({ offer: [], rest: ["Товарные строки"] })
  expect(split(renamed.changes, [finding("name", node), names], "tidy-scheme")).toEqual({
    findings: { name: ["Товарные строки"] }, offer: [], rest: [],
  })
  expect(split(second.changes, [offer("tidy-scheme", "Сумма")], "tidy-scheme")).toEqual({
    findings: {}, offer: [], rest: ["Подготовка продаж", "Сумма"],
  })
})

test("without the diagrams the parts of a new submodel are new nodes, and a repeated one is known by its GUID alone", () => {
  const { schemaPair: _pair, ...changes } = second.changes
  const variables = finding("variables", "{6620F9DE-E585-39C7-88A9-35255088EBB7}")

  expect(split(changes, [finding("source", guid("Продажи")), variables, offer("group-blocks", "Сумма", "Отбор", "Проверка")], "group-blocks")).toEqual({
    findings: { source: ["Подготовка продаж", "Продажи"], variables: ["Переменные сценария"] },
    offer: [],
    rest: ["Сумма", "Входной узел", "Выходной узел", "Проверка", "Группы"],
  })
})

test("nothing is said of a finding whose nodes the review did not identify", () => {
  const unknown = { ...finding("unknown"), nodes: [{ label: "Импорт продаж" }] }
  const partly = { ...finding("partly", "import"), nodes: [{ label: "Импорт продаж", guid: "import" }, { label: "Отчёт" }] }

  expect(split(first.changes, [unknown, finding("structure"), partly]).findings).toEqual({ partly: ["Импорт продаж"] })
})

test("a new name or place is no change of what a node does, and anything else is", () => {
  const rows = (changes: PackageChanges) => nodeRows(changes, (key) => key)

  expect(sameSettings(rows(renamed.changes))).toBe(true)
  expect(sameSettings([])).toBe(true)
  // A setting, a link and a new node, each alone.
  expect(rows(first.changes).map((row) => sameSettings([row]))).toEqual([false, false, false, false, false])
  expect(sameSettings([...rows(renamed.changes), ...rows(second.changes)])).toBe(false)
})

test("the first lines are cut inside a node, and no line is lost or told twice", () => {
  const rows = nodeRows(first.changes, (key) => key).map((row) => ({ ...row, facts: row.facts.filter((fact) => !fact.same) }))
  const lines = (part: ReturnType<typeof cutRows>["shown"]) => part.flatMap((row) => row.facts.map((fact) => `${row.label}: ${fact.label}`))
  const { shown, more } = cutRows(rows, 3)

  expect(lines(shown)).toHaveLength(3)
  expect([...lines(shown), ...lines(more)]).toEqual(lines(rows))
  expect(shown.at(-1)?.label).toBe(more[0].label)
  expect(cutRows(rows.slice(0, 1), 3).more).toEqual([])
})

/** `dock_prepare` with its receipt: the copy that is open for work. A copy that is made anew has another revision, also under the same name. */
const prepared = (id: string, path: string, { originalPath = "/analyst/Продажи.lgp", revision = "a" } = {}) =>
  turn(id, { loginom: {
    v: 1, operationId: id, state: "settled", status: "SUCCEEDED",
    agentCopy: { originalPath, path, ...(revision && { revision: revision.repeat(64) }) },
  } })

/** A confirmed Save. That of a copy also tells how the copy compared, here that it could not be. */
const kept = (
  id: string,
  path: string,
  { operationId = id, outcome = { loginomCopyReviewSkipped: "busy" } }: { operationId?: string; outcome?: SessionMessageToolStateCompleted["metadata"] } = {},
) =>
  turn(id, {
    loginom: { v: 1, operationId, state: "settled", status: "SUCCEEDED", kind: "save", evidence: [{ kind: "saved", path }] },
    ...outcome,
  })

const copy = "/analyst/Копии агента/Продажи — правка агента.lgp"

const nextCopy = "/analyst/Копии агента/Продажи — правка агента 2.lgp"

test("the copy of the fixes is the file of their last confirmed save, also when the work went on in the next one", () => {
  const path = (...messages: SessionMessageInfo[]) => reviewChanges(session, messages, review).copyPath
  const start = [sent("msg_fix"), prepared("msg_prepare", copy), first.message]

  expect(path(...start, sent("msg_again"), prepared("msg_reopen", copy), kept("msg_next", nextCopy))).toBe(nextCopy)
  // Once more in the same file: its Save needs no other proof.
  expect(path(...start, sent("msg_again"), kept("msg_next", nextCopy), kept("msg_last", nextCopy, { outcome: {} }))).toBe(nextCopy)
  // Without a Save there is only the file that was prepared, and the comparison of an old record names its copy itself.
  expect(path(sent("msg_fix"), prepared("msg_prepare", copy))).toBe(copy)
  expect(path(sent("msg_fix"), first.message)).toBe(copy)
  expect(path(...start, turn("msg_equal", { loginomPackageUnchanged: true }))).toBe(copy)
  // A record of an earlier version has no word about the comparison, and the file is known by its name. A copy that was
  // made after it and never saved has no work in it.
  expect(path(sent("msg_fix"), prepared("msg_prepare", copy), kept("msg_save", copy, { outcome: {} }), prepared("msg_anew", nextCopy))).toBe(copy)
})

test("a file is not taken for the copy because it was saved in the turn of a fix", () => {
  const path = (...messages: SessionMessageInfo[]) => reviewChanges(session, [sent("msg_fix"), prepared("msg_prepare", copy), ...messages], review).copyPath

  // Another name that the person asked for, or a package of the agent's own: neither is compared with an original.
  expect(path(first.message, kept("msg_named", "/analyst/Продажи за год.lgp", { outcome: {} }))).toBe(copy)
  // The copy of another package, and the work on this one after it.
  const other = prepared("msg_other", "/analyst/Копии агента/Склад — правка агента.lgp", { originalPath: "/analyst/Склад.lgp" })
  const otherSaved = kept("msg_other_save", "/analyst/Копии агента/Склад — правка агента.lgp")
  expect(path(other, otherSaved)).toBe(copy)
  expect(path(other, otherSaved, prepared("msg_back", copy), kept("msg_next", nextCopy))).toBe(nextCopy)
  // Work that the person asked for in words is not of this review.
  expect(path(first.message, asked("msg_ask"), kept("msg_next", nextCopy))).toBe(copy)
  // Outside of the fixes nothing counts, and an inspection only repeats the receipt of an earlier Save.
  expect(reviewChanges(session, [prepared("msg_prepare", copy), sent("msg_fix"), other], review).copyPath).toBeUndefined()
  expect(path(kept("msg_save", copy), kept("msg_next", nextCopy), kept("msg_inspect", copy, { operationId: "msg_save" }))).toBe(nextCopy)
})

// Two findings of one review, each sent in a round of its own. `first` changes the import, `second` the formula of another
// original, and `rewired` the filter of the same original as `first`.
const source = finding("source", "import")

const later = finding("later", "filter", guid("Сумма"))

/** Where the card puts the rows of the comparison that these rounds end with. */
function told(messages: SessionMessageInfo[], ...findings: PackageReviewReport["findings"]) {
  const from = reviewed(...findings)
  const found = reviewChanges(session, messages, { turnID: "msg_review", report: from })

  if (!found.review) throw Error("Expected a comparison")
  const rows = nodeRows(found.review, (key) => key)
  const parts = splitRows(rows, found.review, from, reviewOutcome(reviewRounds(messages, "msg_review")))
  const labels = (rows: typeof parts.rest) => rows.map((row) => row.label)

  return {
    findings: Object.fromEntries([...parts.findings].map(([id, rows]) => [id, labels(rows)])),
    offer: labels(parts.offer),
    rest: labels(parts.rest),
  }
}

const round = (id: string, ...findings: PackageReviewReport["findings"]) => sent(id, { from: reviewed(...findings), chosen: findings.map(({ id }) => id) })

/** The same comparison, of another file of the copy. */
const comparedAs = (id: string, { record }: typeof first, copyPath: string) =>
  turn(id, { loginomPackageChanges: {
    ...record, turnID: id, copyPath, schemaPair: { ...record.schemaPair, after: { ...record.schemaPair.after, packagePath: copyPath } },
  } })

const madeAnew = prepared("msg_anew", nextCopy, { revision: "b" })

test("a finding is silent when the original took its fix in and a new copy was compared", () => {
  const start = [round("msg_fix", source), prepared("msg_prepare", copy), first.message, round("msg_again", later)]

  // The import is as it was in the new original, and the fix is there: «не изменились» would blame the fix for it.
  expect(told([...start, madeAnew, comparedAs("msg_last", second, nextCopy)], source, later)).toEqual({
    findings: { later: ["Подготовка продаж", "Сумма"] }, offer: [], rest: [],
  })
  // A copy that is made after a discard has the name of the one before it.
  const anew = prepared("msg_anew", copy, { revision: "b" })
  expect(told([...start, anew, comparedAs("msg_last", second, copy)], source, later).findings).toEqual({ later: ["Подготовка продаж", "Сумма"] })
  // The receipts of earlier versions have no revision.
  const old = prepared("msg_anew", nextCopy, { revision: "" })
  expect(told([start[0], first.message, start[3], old, comparedAs("msg_last", second, nextCopy)], source, later).findings).toEqual({ later: ["Подготовка продаж", "Сумма"] })
  // It was made between the rounds, when the person asked for something else.
  const between = [...start.slice(0, 3), asked("msg_ask"), madeAnew, round("msg_again", later), comparedAs("msg_last", second, nextCopy)]
  expect(told(between, source, later).findings).toEqual({ later: ["Подготовка продаж", "Сумма"] })
})

test("what a later round did to the node of a silent finding or offer is among the other changes", () => {
  const formula = finding("formula", guid("Сумма"))
  const blocks = offer("group-blocks", "Сумма", "Отбор", "Проверка")

  const messages = [
    round("msg_fix", formula, blocks), prepared("msg_prepare", copy), first.message,
    round("msg_again", source), madeAnew, comparedAs("msg_last", second, nextCopy),
  ]

  expect(told(messages, formula, blocks, source)).toEqual({ findings: { source: [] }, offer: [], rest: ["Подготовка продаж", "Сумма"] })
  // Sent once more, the finding is of the last round.
  const again = [...messages.slice(0, 3), round("msg_again", source, formula), ...messages.slice(4)]
  expect(told(again, formula, blocks, source).findings).toEqual({ source: [], formula: ["Подготовка продаж", "Сумма"] })
})

test("a finding keeps its answer while the work goes on in the next file of the same copy", () => {
  // Without the diagrams nothing tells that the original is the same, but the receipts tell that the copy is.
  const { schemaPair: _pair, ...record } = first.record

  const saved = (id: string) => turn(id, { loginomPackageChanges: { ...record, turnID: id, copyPath: nextCopy } })

  const messages = [
    round("msg_fix", source), prepared("msg_prepare", copy), kept("msg_save", copy),
    round("msg_again", later), prepared("msg_reopen", copy), saved("msg_next"),
    round("msg_third", later), prepared("msg_bound", nextCopy, { revision: "b" }), saved("msg_last"),
  ]

  expect(told(messages, source, later).findings).toEqual({
    source: ["Импорт продаж"], later: ["Проверка пустых значений", "Фильтр по дате"],
  })
})

test("a copy made anew from the same original answers for the earlier findings too", () => {
  // The window was lost and the copy went on in a new file, or the edits were discarded: the originals of the two
  // comparisons are the same, and it is not the original that has the fix.
  const messages = (last: SessionMessageInfo) => [
    round("msg_fix", source), prepared("msg_prepare", copy), first.message, round("msg_again", later), madeAnew, last,
  ]

  expect(told(messages(comparedAs("msg_last", first, nextCopy)), source, later).findings.source).toEqual(["Импорт продаж"])
  expect(told(messages(comparedAs("msg_last", rewired, nextCopy)), source, later).findings).toEqual({ source: [], later: ["Фильтр по дате"] })
  // Without the diagrams, or without a comparison of the first copy, nothing tells the originals apart.
  const { schemaPair: _pair, ...flat } = first.record
  const unproved = turn("msg_last", { loginomPackageChanges: { ...flat, turnID: "msg_last", copyPath: nextCopy } })
  expect(Object.keys(told(messages(unproved), source, later).findings)).toEqual(["later"])
  // Nor does an original that looks the same after a fix that the diagrams do not show.
  const { before } = first.record.schemaPair

  const unseen = turn("msg_first", { loginomPackageChanges: {
    ...first.record, schemaPair: { ...first.record.schemaPair, after: { ...before, packagePath: copy } },
  } })

  const alike = messages(comparedAs("msg_last", first, nextCopy)).with(2, unseen)
  expect(Object.keys(told(alike, source, later).findings)).toEqual(["later"])
  const uncompared = messages(comparedAs("msg_last", first, nextCopy)).with(2, kept("msg_first", copy))
  expect(Object.keys(told(uncompared, source, later).findings)).toEqual(["later"])
})

test("a comparison of the copy before it says nothing of a finding that was fixed in a new one", () => {
  const messages = [
    round("msg_fix", source), prepared("msg_prepare", copy), first.message, round("msg_again", later), madeAnew, kept("msg_last", nextCopy),
  ]

  expect(told(messages, source, later)).toEqual({
    findings: { source: ["Импорт продаж"] }, offer: [],
    rest: ["Проверка пустых значений", "Промежуточная выгрузка", "Фильтр по дате", "Выручка по регионам"],
  })
})

test("a comparison that the page makes again is of the copy that was saved last", () => {
  const from = reviewed(source, later)

  const after = (...saves: SessionMessageInfo[]) => {
    const messages = [round("msg_fix", source), prepared("msg_prepare", copy), first.message, round("msg_again", later), ...saves]
    const { apart, apartAgain } = reviewChanges(session, messages, { turnID: "msg_review", report: from })

    return [[...apart], [...apartAgain]]
  }

  // The recorded comparison is of the first copy, and the new one will be of the second.
  expect(after(madeAnew, kept("msg_last", nextCopy))).toEqual([["later"], ["source"]])
  expect(after(madeAnew, comparedAs("msg_last", second, nextCopy))).toEqual([["source"], ["source"]])
  expect(after(prepared("msg_reopen", copy), kept("msg_last", nextCopy))).toEqual([[], []])
})

test("a new copy without a single edit names the findings that it has no answer for", () => {
  const from = reviewed(source, later)

  const messages = [
    round("msg_fix", source), prepared("msg_prepare", copy), first.message,
    round("msg_again", later), madeAnew, turn("msg_equal", { loginomPackageUnchanged: true }),
  ]

  const { unchanged, apart } = reviewChanges(session, messages, { turnID: "msg_review", report: from })
  expect([unchanged, ...apart]).toEqual([true, "source"])
})

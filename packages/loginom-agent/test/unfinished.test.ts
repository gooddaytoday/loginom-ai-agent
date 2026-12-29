import { expect, test } from "bun:test"
import { decisionsMarker, decisionsReportTool } from "../src/decisions-contract"
import { fixNumbersSource, packageFixMarker, packageFixReportTool, packageReviewReportTool, refusedRead } from "../src/package-review-contract"
import {
  blocksLeftSource, blocksOwed, blocksReminder, blocksSource, calledOffReminder, calledOffSource, calledOffSteps, decisionsBefore, decisionsFactsMarker, decisionsNote, decisionsNoteOwed, decisionsOwed, decisionsReminder, decisionsSource, fixNote, fixNumbersOld, fixReportOwed, fixReportSource, numbersDenied, numbersRead, numbersRecord, numbersUntold, openReport, resultsRead, reviewReportOwed, reviewReportSource, unfinishedReminder,
  unfinishedSource, unfinishedSteps,
} from "../src/unfinished"

type Messages = Parameters<typeof unfinishedSteps>[0]
type Part = Record<string, unknown>

const call = (name: string, input: Part = {}, state: Part = {}): Part => ({
  type: "tool",
  id: `call_${name}`,
  name,
  state: { status: "completed", input, content: [], ...state },
})
const todos = (...statuses: string[]) =>
  call("todowrite", { todos: statuses.map((status, index) => ({ content: `Шаг ${index + 1}`, status })) })
const apply = (state?: Part) => call("loginom_dock_node_apply", { operation_id: "a" }, state)
const says = (text: string): Part => ({ type: "text", text })
const answer = (parts: Part[], agent = "build") => ({ type: "assistant", agent, content: parts })
const sentBack = { type: "synthetic", text: "", metadata: { source: unfinishedSource } }
const steps = (...messages: unknown[]) => unfinishedSteps([{ type: "user", text: "Строй" }, ...messages] as Messages)
const open = [todos("completed", "in_progress", "pending"), apply()]

test("a draft reported halfway leaves the open steps", () => {
  const saved = call("loginom_dock_action_run", { action_key: "package.save_checkpoint" }, {
    metadata: { loginom: { v: 1, operationId: "save", state: "settled", status: "SUCCEEDED" } },
  })
  const left = steps(answer([...open, saved]), answer([says("Сохранён черновик. Расчёт не завершён.")]))
  expect(left).toEqual(["Шаг 2", "Шаг 3"])
  expect(unfinishedReminder(left!)).toContain("«Шаг 2», «Шаг 3»")
})

test("steps called off to end the turn are asked about once", () => {
  const off = (...messages: unknown[]) => calledOffSteps([{ type: "user", text: "Строй" }, ...messages] as Messages)
  const closed = answer([apply(), todos("completed", "cancelled", "cancelled"), says("Готово, проверки не завершены.")])
  expect(off(closed)).toEqual(["Шаг 2", "Шаг 3"])
  expect(steps(closed)).toBeUndefined()
  expect(calledOffReminder(["Шаг 2"])).toContain("«Шаг 2»")
  expect(off(closed, { type: "synthetic", text: "", metadata: { source: calledOffSource } }, answer([says("Так и надо.")]))).toBeUndefined()
  // Nothing was built, the last call failed, the person is asked: the turn ends as it does with open steps.
  expect(off(answer([todos("cancelled"), says("Не нужно.")]))).toBeUndefined()
  expect(off(answer([apply(), todos("cancelled"), apply({ status: "error", error: { message: "denied" } })]))).toBeUndefined()
  expect(off(answer([apply(), todos("completed", "cancelled"), says("Оставить без проверки?")]))).toBeUndefined()
  expect(off(answer([apply(), todos("completed")]))).toBeUndefined()
})

const node = (id: string, type: string, sources: string[] = [], state: Part = {}) => {
  const ref = (node_id: string) => ({ document_id: "doc", workflow_id: "wf", node_id })
  const loginom = { v: 1, operationId: id, state: "settled", status: "SUCCEEDED", stepNode: ref(id) }
  const input = {
    operation_id: id,
    target: { kind: "new", type, label: `Шаг ${id}` },
    inputs: sources.map((source, index) => ({ source: ref(source), output: 0, input: index })),
  }
  return call("loginom_dock_node_apply", input, { metadata: { loginom }, ...state })
}
const draft = call("loginom_dock_prepare", { intent: "new_draft" })
const built = [
  draft,
  node("sales", "imports.text"),
  node("risk", "integration.soap_request", ["sales"]),
  node("parsed", "transform.calculator", ["risk"]),
  node("joined", "transform.join_data", ["sales", "parsed"]),
  node("total", "transform.group_data", ["joined"]),
]
const loose = (...messages: unknown[]) => blocksOwed([{ type: "user", text: "Построй" }, ...messages] as Messages)
const labels = (offer: ReturnType<typeof loose>) => offer?.chains.map((chain) => chain.map((step) => step.guid))

test("a scenario built from nothing is asked once for its logical blocks", () => {
  const done = answer([says("Готово, итог в таблице.")])
  // The source, the request and the result stay outside; the steps between them may be a block.
  expect(labels(loose(answer(built), done))).toEqual([["parsed", "joined"]])
  expect(blocksReminder(loose(answer(built), done)!)).toContain("- «Шаг parsed» parsed; «Шаг joined» joined")
  // A person who builds step by step gets submodels only on request (references/blocks.md of the skill).
  expect(blocksReminder({ chains: [], gathered: 0, extended: false })).toMatch(/собирает сценарий по шагам или просил без подмоделей — ничего не меняй/)
  // The compaction of a long build takes nothing away: the turn still has its calls.
  expect(labels(loose(answer(built.slice(0, 4)), { type: "compaction", summary: "" }, answer(built.slice(4)), done))).toEqual([["parsed", "joined"]])
  expect(loose(answer(built), done, { type: "synthetic", text: "", metadata: { source: blocksSource } }, answer([apply()]), done)).toBeUndefined()
  // An unfinished list comes first, and a turn that must not go on is left alone.
  expect(loose(answer([todos("pending"), ...built]), done)).toBeUndefined()
  expect(loose(answer([...built, says("Какой порог взять?")]))).toBeUndefined()
  expect(loose(answer([...built, apply({ status: "error", error: { message: "denied" } })]))).toBeUndefined()
})

test("a refused step that may be sent again corrected is no reason to leave the rest undone", () => {
  const refused = (retryAvailable: boolean, outcome = "not_applied") =>
    call("loginom_dock_node_wait", { operation_id: "quality" }, {
      status: "error",
      error: { message: "Component unavailable" },
      metadata: { loginom: { v: 1, operationId: "quality", state: "settled", step: { outcome, retryAvailable } } },
    })
  const off = (...messages: unknown[]) => calledOffSteps([{ type: "user", text: "Строй" }, ...messages] as Messages)
  const stops = answer([says("Отчёт пока не готов.")])
  expect(steps(answer([...open, refused(true)]), stops)).toEqual(["Шаг 2", "Шаг 3"])
  expect(off(answer([apply(), refused(true), todos("completed", "cancelled")]), stops)).toEqual(["Шаг 2"])
  // An outcome nobody knows, or a step that cannot be repeated, still explains why the agent stops.
  expect(steps(answer([...open, refused(false, "check_required")]), stops)).toBeUndefined()
  expect(steps(answer([...open, refused(false)]), stops)).toBeUndefined()
})

test("blocks are not asked for while Loginom holds an operation nobody could close", () => {
  const settled = (name: string, operationId: string, outcome: string, status = "completed") =>
    call(name, { operation_id: operationId }, {
      status,
      ...(status === "error" && { error: { message: outcome } }),
      metadata: { loginom: { v: 1, operationId, state: "settled", step: { outcome } } },
    })
  const stopped = settled("loginom_dock_node_wait", "join", "check_required", "error")
  const refused = settled("loginom_dock_operation_recover", "join", "check_required", "error")
  const looked = settled("loginom_dock_operation_inspect", "join", "check_required")
  const done = answer([says("Завершить расчёт не удалось.")])
  expect(loose(answer([...built, stopped, refused, looked]), done)).toBeUndefined()
  // Released, the draft can be changed again.
  const released = settled("loginom_dock_operation_recover", "join", "released")
  expect(labels(loose(answer([...built, stopped, released]), done))).toEqual([["parsed", "joined"]])
})

test("blocks are not asked for where there is nothing to gather or the choice is made", () => {
  const done = answer([says("Готово.")])
  expect(loose(answer([...built, call("loginom_dock_node_group", { operation_id: "g" }, { status: "error", error: { message: "Leave «Шаг parsed» out" } }), apply()]), done)).toBeUndefined()
  expect(loose(answer([call("loginom_dock_prepare", { intent: "open_package", package_path: "/user/a.lgp" }), ...built.slice(1)]), done)).toBeUndefined()
  expect(loose(answer(built.filter((_, index) => index !== 4)), done)).toBeUndefined()
  // A helper that was deleted, and a step that never succeeded, are not on the diagram.
  const removed = call("loginom_dock_node_delete", { operation_id: "d", node: { node_id: "joined" } }, {
    metadata: { loginom: { v: 1, operationId: "d", state: "settled", status: "SUCCEEDED" } },
  })
  expect(loose(answer([...built, removed]), done)).toBeUndefined()
  const failed = node("joined", "transform.join_data", ["sales", "parsed"], { status: "error", error: { message: "FAILED" } })
  Object.assign((failed.state as { metadata: { loginom: Part } }).metadata.loginom, { status: "FAILED" })
  expect(loose(answer([...built.slice(0, 4), failed, built[5]!]), done)).toBeUndefined()
  // It stays on the diagram with its links, so the step that sets it up makes the chain whole.
  const target = { kind: "existing", type: "transform.join_data", ref: { node_id: "joined" } }
  const loginom = { v: 1, operationId: "again", state: "settled", status: "SUCCEEDED", stepNode: { document_id: "doc", workflow_id: "wf", node_id: "joined" } }
  const again = call("loginom_dock_node_apply", { operation_id: "again", target, inputs: [] }, { metadata: { loginom } })
  expect(loose(answer([...built.slice(0, 4), failed, again, built[5]!]), done)?.chains).toEqual([
    [{ guid: "parsed", label: "Шаг parsed" }, { guid: "joined", label: "Шаг joined" }],
  ])
})

const names = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `s${from + index}`)
/** «sales → s1 → … → total», every step taking the one before it. */
const line = (count: number) =>
  ["sales", ...names(1, count), "total"].map((id, index, all) =>
    node(id, index ? "transform.calculator" : "imports.text", index ? [all[index - 1]!] : []),
  )
const gather = (id: string, ids: string[], state: Part = {}) =>
  call("loginom_dock_node_group", { operation_id: id, nodes: ids.map((node_id) => ({ document_id: "doc", workflow_id: "wf", node_id })), label: id }, {
    metadata: { loginom: { v: 1, operationId: id, state: "settled", status: "SUCCEEDED", step: { outcome: "completed", retryAvailable: false, persistence: "unknown", save: null } } },
    ...state,
  })
const reminded = (source: string) => ({ type: "synthetic", text: "", metadata: { source } })

test("a scenario gathered in part goes back once for the steps that are still outside", () => {
  const done = answer([says("Готово, схема собрана в 2 блока.")])
  const left = (count: number, ...blocks: string[][]) =>
    loose(answer([draft, ...line(count), ...blocks.map((ids, index) => gather(`block${index}`, ids))]), done)
  // A submodel in the middle parts what is left: no block can reach over it.
  expect(labels(left(12, ["s4", "s5"]))).toEqual([names(1, 3), names(6, 12)])
  expect(left(12, ["s4", "s5"])?.gathered).toBe(2)
  expect(labels(left(12, names(1, 3), names(4, 6)))).toEqual([names(7, 12)])
  // Five steps, or a small share of a long scheme, are no reason to keep the person waiting.
  expect(left(12, names(1, 7))).toBeUndefined()
  expect(left(24, names(1, 18))).toBeUndefined()
  expect(labels(left(18, names(1, 12)))).toEqual([names(13, 18)])

  // The first reminder left the word to the model: a step-by-step build, or a person who wants no submodels, ends it there.
  expect(loose(answer([draft, ...line(12)]), done, reminded(blocksSource), done)).toBeUndefined()
  const partly = answer([draft, ...line(12), gather("block", names(1, 3))])
  expect(labels(loose(answer([draft, ...line(12)]), done, reminded(blocksSource), answer([gather("block", names(1, 3))]), done))).toEqual([names(4, 12)])
  expect(loose(partly, done, reminded(blocksLeftSource), done)).toBeUndefined()
  expect(loose(partly, done, reminded(blocksLeftSource), answer([gather("more", names(4, 5))]), done)).toBeUndefined()
})

test("a reminder of blocks keeps the result for the person whole, with the sentence about blocks last", () => {
  const table = "| Месяц | Сумма |\n|---|---|\n| Октябрь | 120 |"
  const first = loose(answer([draft, ...line(12)]), answer([says(table)]))!
  const blocks = answer([gather("block", names(1, 3))])
  const second = (...between: unknown[]) =>
    blocksReminder(loose(answer([draft, ...line(12)]), answer([says(table)]), reminded(blocksSource), blocks, ...between, answer([says("Итог: 120.")]))!)
  for (const text of [blocksReminder(first), second()]) {
    expect(text).toMatch(/дай прежний итог целиком[^\n]*таблицы[^\n]*пояснения[^\n]*В самом конце[^\n]*о блоках/)
    expect(text).toMatch(/связанные шаги остались снаружи[^\n]*сколько их и почему/)
    expect(text).toMatch(/собирает сценарий по шагам или просил без подмоделей — ничего не меняй/)
  }
  expect(second()).toContain("шагов в подмоделях — 3, связанных шагов снаружи — 9")
  expect(second()).toContain("«Шаг s4» s4; «Шаг s5» s5")
  // «Собери подготовку в подмодель» asks for one block and no more.
  expect(second()).toContain("пользователь сам назвал, что собрать")
  expect(blocksReminder(first)).not.toContain("сам назвал")
  // A compaction between the two answers takes the table away from the model, so the service gives it back.
  expect(second()).not.toContain(table)
  expect(second({ type: "compaction", summary: "Итог: 120." })).toContain(table)

  expect(blocksReminder(first)).not.toContain("Бери только шаги")
  // Nobody may have asked to save an opened package.
  expect(blocksReminder({ ...first, extended: true })).toContain("Если в этом ходе ты уже сохранял пакет, сохрани его снова")
  expect(blocksReminder({ ...first, extended: true })).toContain("Бери только шаги из списка: остальная схема была в пакете раньше")
})

test("no more steps are asked for where Loginom refused, a block was taken apart, or an operation is held", () => {
  const done = answer([says("Готово.")])
  const refusal = { status: "error", error: { message: "Leave «Шаг s1» out" }, metadata: {} }
  expect(loose(answer([draft, ...line(12), gather("block", names(1, 3), refusal), apply()]), done)).toBeUndefined()
  const apart = call("loginom_dock_node_ungroup", { operation_id: "apart" })
  expect(loose(answer([draft, ...line(12), gather("block", names(1, 3)), apart]), done)).toBeUndefined()
  const held = call("loginom_dock_operation_inspect", { operation_id: "late" }, {
    metadata: { loginom: { v: 1, operationId: "late", state: "settled", step: { outcome: "check_required" } } },
  })
  expect(loose(answer([draft, ...line(12), gather("block", names(1, 3)), held]), done)).toBeUndefined()
  expect(loose(answer([draft, ...line(12), gather("block", names(1, 3)), says("Собрать остальное?")]))).toBeUndefined()
})

test("a turn ends when its last call says why", () => {
  const failed = { loginom: { v: 1, operationId: "a", state: "settled", status: "FAILED" } }
  expect(steps(answer([...open, apply({ metadata: failed })]), answer([says("Loginom отказал.")]))).toBeUndefined()
  expect(steps(answer([...open, apply({ status: "error", error: { message: "denied" } })]))).toBeUndefined()
  expect(steps(answer([...open, call("loginom_connection_required", {}, { metadata: { connectionRequired: true } })])))
    .toBeUndefined()
})

test("an answer, a question, a plan and a finished list are left alone", () => {
  expect(steps(answer([todos("pending"), call("loginom_dock_workspace_observe"), says("Вот схема.")]))).toBeUndefined()
  expect(steps(answer([...open, says("Какой порог взять? ")]))).toBeUndefined()
  expect(steps(answer([...open, says("План.")], "plan"))).toBeUndefined()
  expect(steps(answer([...open, todos("completed", "cancelled"), says("Готово.")]))).toBeUndefined()
  expect(steps(answer([apply(), says("Готово.")]))).toBeUndefined()
})

test("a turn is sent back only while it moves, and not for ever", () => {
  const stops = answer([says("Черновик сохранён.")])
  expect(steps(answer(open), stops, sentBack, stops)).toBeUndefined()
  expect(steps(answer(open), stops, sentBack, answer([call("loginom_dock_workspace_observe")]), stops)).toBeUndefined()
  expect(steps(answer(open), stops, sentBack, answer([apply()]), stops)).toEqual(["Шаг 2", "Шаг 3"])
  const rounds = (count: number) => Array.from({ length: count }, () => [sentBack, answer([apply()]), stops]).flat()
  expect(steps(answer(open), stops, ...rounds(9))).toBeDefined()
  expect(steps(answer(open), stops, ...rounds(10))).toBeUndefined()
})

const report = (state?: Part) => call(packageFixReportTool, { version: 1, items: [] }, state)
const refused = { status: "error", error: { message: "The fix report has no item for: period." } }
const owed = (...messages: unknown[]) => fixReportOwed([{ type: "user", text: "Исправь" }, ...messages] as Messages)

test("an accepted fix report ends the work, and a refused one changes nothing", () => {
  const stops = answer([says("Исправил 1 из 2.")])
  expect(steps(answer([...open, report()]), stops)).toBeUndefined()
  expect(steps(answer([...open, report(refused)]), stops)).toEqual(["Шаг 2", "Шаг 3"])
  expect(steps(answer(open), stops, sentBack, answer([report(refused)]), stops)).toBeUndefined()
  expect(steps(answer([todos("pending"), report(refused)]), stops)).toBeUndefined()
})

test("a fix that worked in Loginom owes a report, however it ends", () => {
  const failed = apply({ status: "error", error: { message: "LOGINOM_CALL_UNCERTAIN" } })
  expect(owed(answer([apply(), says("Готово.")]))).toBe(true)
  expect(owed(answer([failed, says("Копия не создалась.")]))).toBe(true)
  expect(owed(answer([apply(), says("Какой порог взять?")]))).toBe(true)
  expect(owed(answer([apply(), report(refused), says("Готово.")]))).toBe(true)
  expect(owed(answer([apply(), report(), says("Готово.")]))).toBe(false)
})

test("a fix owes no report before its work, while it waits for the connection, in planning, or twice", () => {
  const connection = call("loginom_connection_required", {}, { metadata: { connectionRequired: true } })
  expect(owed(answer([call("skill", { id: "workflow-refactor" }), call("loginom_dock_workspace_observe"), says("Вот схема.")])))
    .toBe(false)
  expect(owed(answer([report(refused), says("Готово.")]))).toBe(false)
  expect(owed(answer([apply(), connection, todos("pending"), says("Подключите Loginom.")]))).toBe(false)
  expect(owed(answer([apply(), says("План.")], "plan"))).toBe(false)
  const asked = { type: "synthetic", text: "", metadata: { source: fixReportSource } }
  expect(owed(answer([apply(), says("Готово.")]), asked, answer([apply(), says("Готово.")]))).toBe(false)
})

type Outcome = { findingId: string; status: "fixed" | "unchecked" | "failed"; text: string; checkedBy?: string }
const outcome = (findingId: string, status: Outcome["status"], checkedBy?: string): Outcome =>
  ({ findingId, status, text: "Что вышло.", ...(checkedBy && { checkedBy }) })
const open3 = (items: Outcome[], ...messages: unknown[]) =>
  openReport([{ type: "user", text: "Исправь" }, ...messages] as Messages, { version: 1, items })
const back = (items: Outcome[], error = "Not finished yet: first.") =>
  answer([call(packageFixReportTool, { version: 1, items }, { status: "error", error: { message: error } })])
const step = (operationId: string, status = "SUCCEEDED") =>
  call("loginom_dock_node_read", { operation_id: operationId }, { metadata: { loginom: { v: 1, operationId, state: "settled", status } } })

test("a report comes back with every finding that is still open, and with the way to close each", () => {
  // Two edits without a look at their result and one finding waved off, seen with a model at a low effort.
  const items = [outcome("xml", "failed"), outcome("date", "unchecked"), outcome("reason", "unchecked")]
  const told = open3(items, answer([apply()]))!
  expect(told).toStartWith("Not finished yet: xml, date, reason.")
  // The result counts, not the tool that the approach happened to name.
  expect(told).toMatch(/^xml: .*not the tool the approach names.*RegExMatch/m)
  // Data without the case is no reason to leave a formula unproven.
  expect(told).toMatch(/^date, reason: .*show the rule on example values/m)
  expect(open3([outcome("xml", "fixed", "a"), outcome("date", "fixed", "b")], answer([step("a"), step("b")]))).toBeUndefined()
})

test("a finding stays open only with the step that Loginom refused", () => {
  const items = [outcome("xml", "failed", "a"), outcome("date", "unchecked", "b")]
  expect(open3(items, answer([step("a", "NOT_APPLIED"), step("b", "FAILED"), apply()]))).toBeUndefined()
  expect(open3(items, answer([step("a", "NOT_APPLIED"), step("b"), apply()]))).toStartWith("Not finished yet: date.")
  // One refused step excuses its own finding and no other, also when it was the last thing done.
  expect(open3([outcome("xml", "failed", "a"), outcome("date", "failed")], answer([apply(), step("a", "FAILED")])))
    .toStartWith("Not finished yet: date.")
  const connection = call("loginom_connection_required", {}, { metadata: { connectionRequired: true } })
  expect(open3(items, answer([apply(), connection]))).toBeUndefined()
})

test("a report comes back after every finding settled, and twice when nothing moves", () => {
  const all = [outcome("xml", "failed"), outcome("date", "unchecked"), outcome("reason", "unchecked")]
  const two = [outcome("xml", "failed"), outcome("date", "fixed", "b"), outcome("reason", "unchecked")]
  const one = [outcome("xml", "failed"), outcome("date", "fixed", "b"), outcome("reason", "fixed", "c")]
  const start = [answer([apply()]), back(all), answer([step("b")])]
  expect(open3(two, ...start)).toStartWith("Not finished yet: xml, reason.")
  expect(open3(one, ...start, back(two), answer([step("c")]))).toStartWith("Not finished yet: xml.")
  expect(open3(one, ...start, back(two), answer([step("c")]), back(one))).toStartWith("Not finished yet: xml.")
  expect(open3(one, ...start, back(two), answer([step("c")]), back(one), back(one))).toBeUndefined()
  expect(open3(all, answer([apply()]), back(all))).toBeDefined()
  expect(open3(all, answer([apply()]), back(all), back(all))).toBeUndefined()
})

test("a finding sent back becomes fixed only by a step begun after that", () => {
  const sent = back([outcome("date", "unchecked"), outcome("xml", "failed")])
  expect(open3([outcome("date", "fixed", "a"), outcome("xml", "failed")], answer([step("a")]), sent)).toMatch(/date.*a step you began after it/)
  expect(open3([outcome("date", "fixed", "b"), outcome("xml", "fixed", "b")], answer([step("a")]), sent, answer([step("b")]))).toBeUndefined()
})

test("the turn is reminded of its report again when it was refused since, and not for ever", () => {
  const asked = { type: "synthetic", text: "", metadata: { source: fixReportSource } }
  const stops = answer([says("Исправил 0 из 3.")])
  const items = [outcome("xml", "failed")]
  const round = [asked, back(items), stops]
  expect(owed(answer([apply()]), stops, asked, stops)).toBe(false)
  expect(owed(answer([apply()]), stops, ...round)).toBe(true)
  expect(owed(answer([apply()]), stops, ...round, ...round)).toBe(true)
  expect(owed(answer([apply()]), stops, ...round, ...round, ...round)).toBe(false)
  // The same when its words or numbers were missing: the card must not stay without a result.
  expect(owed(answer([apply()]), stops, asked, answer([report({ status: "error", error: { message: "totals is missing" } })]), stops)).toBe(true)
})

test("names of nodes and blocks are never sent back for a check: nothing is run for the look of the diagram", () => {
  const blocks = outcome("group-blocks", "unchecked")
  const names = outcome("tidy-scheme", "unchecked")
  expect(open3([blocks, names], answer([apply()]))).toBeUndefined()
  expect(open3([outcome("period", "unchecked"), blocks, names], answer([apply()]))).toStartWith("Not finished yet: period.")
  // Sent back for the fix, the names finished meanwhile need no step begun after that.
  const sent = back([outcome("period", "unchecked"), names])
  expect(open3([outcome("period", "fixed", "b"), outcome("tidy-scheme", "fixed", "a")], answer([step("a")]), sent, answer([step("b")])))
    .toBeUndefined()
})

test("an edit that left the node as it was is not a fix", () => {
  // Seen with a small model: it wrote the old formula again, saw the old result and called the finding fixed.
  const edit = (operationId: string, node: string, parameters: object = { expressions: [{ name: "Factor", formula: "1" }] }) =>
    call("loginom_dock_node_apply", { operation_id: operationId, target: { kind: "existing", ref: { node_id: node } }, parameters }, {
      metadata: { loginom: { v: 1, operationId, state: "settled", status: "SUCCEEDED" } },
    })
  const save = (...changed: string[]) =>
    call("loginom_dock_action_run", { action_key: "package.save_checkpoint", operation_id: "save" }, {
      metadata: {
        loginom: { v: 1, operationId: "save", state: "settled", status: "SUCCEEDED" },
        loginomPackageChanges: {
          // A new name leaves the settings as they were.
          edits: [...changed.map((guid) => ({ kind: "node_configured", guid, label: "Узел" })), { kind: "node_renamed", guid: "parse" }],
        },
      },
    })
  const nodes: Record<string, string[]> = { xml: ["PARSE", "reason"], order: ["reason"] }
  const told = (items: Outcome[], ...parts: Part[]) =>
    openReport([{ type: "user", text: "Исправь" }, answer(parts)] as unknown as Messages, { version: 1, items }, (id) => nodes[id] ?? [])
  const items = [outcome("xml", "fixed", "a"), outcome("order", "fixed", "b")]
  // The other finding changed a node that both name, and that says nothing for this one.
  const same = told(items, edit("a", "parse"), edit("b", "reason"), save("reason"))!
  expect(same).toStartWith("Not finished yet: xml.")
  expect(same).toMatch(/^xml: .*the copy still has the settings of the package/m)
  // The same when a later look at the rows is named as the proof.
  expect(told([outcome("xml", "fixed", "c"), outcome("order", "fixed", "b")], edit("a", "parse"), edit("b", "reason"), save("reason"), step("c")))
    .toStartWith("Not finished yet: xml.")
  expect(told(items, edit("a", "parse"), edit("b", "reason"), save("parse", "reason"))).toBeUndefined()
  // A copy without a single change has no comparison to show, only the word that it is the same.
  const equal = call("loginom_dock_action_run", { action_key: "package.save_checkpoint" }, { metadata: { loginomPackageUnchanged: true } })
  expect(told([outcome("xml", "fixed", "a")], edit("a", "parse"), equal)).toStartWith("Not finished yet: xml.")
  // A copy that was not compared proves nothing against the fix, and the comparison before it still counts.
  const skipped = call("loginom_dock_action_run", { action_key: "package.save_checkpoint" }, { metadata: { loginomCopyReviewSkipped: "unreadable" } })
  expect(told([outcome("xml", "fixed", "a")], edit("a", "parse"), skipped)).toBeUndefined()
  expect(told(items, edit("a", "parse"), edit("b", "reason"), save("reason"), skipped)).toStartWith("Not finished yet: xml.")
  // Running a node without new settings is no edit, a later edit is not in the comparison yet, and without one nothing is known.
  expect(told(items, edit("a", "parse", { expressions: [] }), edit("b", "reason"), save("reason"))).toBeUndefined()
  expect(told(items, edit("b", "reason"), save("reason"), edit("a", "parse"))).toBeUndefined()
  expect(told(items, edit("a", "parse"), edit("b", "reason"))).toBeUndefined()
})

test("a review that ends on a refused report is reminded of its card, twice at most", () => {
  const review = (state: object) => ({ type: "assistant", content: [{ type: "tool", name: "loginom_package_review_report", state: { input: {}, ...state } }] })
  const refused = review({ status: "error", error: { message: "Duplicate finding ID: a." } })
  const reminder = { type: "synthetic", metadata: { source: reviewReportSource } }
  const left = (...messages: unknown[]) => reviewReportOwed([{ type: "user", text: "Проверь" }, ...messages] as Messages)
  expect(left(refused)).toBe(true)
  expect(left(refused, reminder, refused)).toBe(true)
  expect(left(refused, reminder, refused, reminder, refused)).toBe(false)
  expect(left(refused, review({ status: "completed" }))).toBe(false)
  // Nothing was reported: a missing package or connection ends a review rightly.
  expect(left({ type: "assistant", content: [{ type: "text", text: "Пакет не найден" }] })).toBe(false)
})

const decided = (state?: Part) => call(decisionsReportTool, { version: 1 }, state)
const turnOf = (...messages: unknown[]) => [{ type: "user", text: "Посчитай потери" }, ...messages] as Messages
const owesNote = (...parts: Part[]) => decisionsNoteOwed(turnOf(answer(parts)))
const receipt = (operationId: string, fields: Part = {}) => ({
  metadata: { loginom: { v: 1, operationId, state: "settled", status: "SUCCEEDED", ...fields } },
})
/** A step on a node that is on the diagram already, by what it asks to change. */
const edit = (id: string, change: Part, type = "transform.calculator", state: Part = receipt(id)) =>
  call("loginom_dock_node_apply", { operation_id: id, target: { kind: "existing", type, ref: { node_id: "total" } }, ...change }, state)
const save = (reply = "Сохранено") =>
  call("loginom_dock_action_run", { action_key: "package.save_checkpoint", operation_id: "save" }, { content: [{ type: "text", text: reply }], ...receipt("save") })

test("a save asks for the decisions while no report was taken since the calculation changed", () => {
  expect(owesNote(...built)).toBe(true)
  expect(owesNote(...built, decided())).toBe(false)
  expect(owesNote(...built, decided({ status: "error", error: { message: "request is empty" } }))).toBe(true)
  expect(owesNote(...built, decided(), edit("rule", { parameters: { formula: "a" } }))).toBe(true)
  expect(owesNote(draft, save())).toBe(false)
})

test("only what is calculated counts as a change of the calculation", () => {
  const changed = (...parts: Part[]) => owesNote(...built, decided(), ...parts)
  expect(changed(edit("unlink", { parameters: {}, inputs: [], remove_inputs: [{ input: 0 }] }))).toBe(true)
  expect(changed(call("loginom_dock_node_delete", { operation_id: "gone", node: { node_id: "joined" } }, receipt("gone")))).toBe(true)
  // A step that ran on is confirmed by the call that waited for it; a look at it later is no new change.
  const started = edit("late", { parameters: { formula: "a" } }, "transform.calculator", receipt("late", { state: "running", status: undefined }))
  const waited = call("loginom_dock_node_wait", { operation_id: "late" }, receipt("late"))
  expect(changed(started, waited)).toBe(true)
  expect(owesNote(...built, started, waited, decided(), waited)).toBe(false)
  // A name, a run, blocks, a file to write, a save, and what Loginom refused.
  expect(changed(edit("name", { target: { kind: "existing", type: "transform.calculator", label: "Потери" }, parameters: {}, inputs: [] }))).toBe(false)
  expect(changed(edit("run", { parameters: { settings: {} }, inputs: [], finish: "execute" }))).toBe(false)
  expect(changed(gather("block", ["parsed", "joined"]), save())).toBe(false)
  expect(changed(node("file", "exports.excel", ["total"]))).toBe(false)
  expect(changed(edit("bad", { parameters: { formula: "a" } }, "transform.calculator", receipt("bad", { status: "FAILED" })))).toBe(false)
})

const found = [
  ["Акты о браке:Номер акта:repeated", "41 значение встречается не один раз, всего в 83 строках из 1 848"],
  ["Акты о браке:rows", "6 строк повторяют другую строку целиком, всего строк 1 854"],
  ["Заказы 3 квартал:Номер заказа:repeated", "18 значений встречаются не один раз, всего в 36 строках из 960"],
  ["Акты о браке:Комиссия, количество:empty", "Пусто в 212 строках из 1 848"],
  ["Цены:Действует до:empty", "Пусто в 37 строках из 412"],
  ["Цены:Цена за единицу, руб.:empty", "Пусто в 9 строках из 412"],
  ["Акты о браке:Причина списания:empty", "Пусто в 154 строках из 1 848"],
  ["Участки:Начальник участка:empty", "Пусто в 3 строках из 24"],
].map(([id, text]) => ({ id: id!, text: text! }))
const compacted = { type: "compaction", status: "completed", reason: "auto", summary: "Строю расчёт потерь." }

test("a draft saved on the way asks for nothing, the save before the answer does", () => {
  // Four saves of one real build: the first three left most of the list open.
  expect(owesNote(todos("completed", "in_progress", "pending", "pending"), ...built, save())).toBe(false)
  expect(owesNote(todos("completed", "completed", "in_progress", "pending"), ...built)).toBe(false)
  // The list as the model last wrote it; the step still open is the saving and the answer.
  expect(owesNote(todos("in_progress", "pending", "pending"), ...built, save(), todos("completed", "completed", "in_progress"))).toBe(true)
  expect(owesNote(...built, todos("completed", "cancelled"))).toBe(true)
  expect(owesNote(...built, todos("pending", "pending"), todos("pending"), call("todowrite", { todos: [] }, { status: "error", error: { message: "bad" } }))).toBe(true)
})

test("the note at a save names the tool, the questions and every fact, and stays short", () => {
  const note = decisionsNote(turnOf(answer(built)), { facts: found })
  expect(note).toContain(decisionsReportTool)
  expect(note).toMatch(/до итогового ответа/)
  expect(note).toMatch(/Какие правила ты выбрал сам/)
  expect(note).toMatch(/Что странно в данных/)
  for (const { id, text } of found) expect(note).toContain(`\`${id}\` — ${text}`)
  expect(note.length).toBeLessThanOrEqual(1200)
  // Nothing was found in the files: no empty list.
  expect(decisionsNote(turnOf(), { facts: [] })).not.toMatch(/пункт data/)
  expect(note).not.toContain("Посчитай потери")
})

test("a compaction in the turn brings the person's request back word for word", () => {
  const told = (text: string) => decisionsNote([{ type: "user", text }, answer(built), compacted] as unknown as Messages, { facts: [] })
  const request = "Посчитай потери по участкам за третий квартал.\nВозвраты не считай."
  expect(told(request)).toContain(request)
  const long = told("x".repeat(1999) + "yz")
  expect(long).toContain("x".repeat(1999) + "y")
  expect(long).not.toContain("z")
  expect(decisionsReminder([{ type: "user", text: request }, answer(built), compacted] as unknown as Messages, { facts: found })).toContain(request)
})

test("a turn that changed a calculation and ends without its decisions is asked for them once", () => {
  const owesReport = (...messages: unknown[]) => decisionsOwed(turnOf(...messages))
  const done = answer([says("Потери — 4 351 855,15 ₽.")])
  expect(owesReport(answer(built), done)).toBe(true)
  expect(owesReport(answer([...built, save(decisionsNote(turnOf(), { facts: [] }))]), done)).toBe(true)
  expect(owesReport(answer([...built, decided()]), done)).toBe(false)
  expect(owesReport(answer(built), done, reminded(decisionsSource), done)).toBe(false)
  // What came after the report is another calculation: its rules are not in the report.
  expect(owesReport(answer([...built, decided(), edit("rule", { parameters: { formula: "a" } })]), done)).toBe(true)
  // The person is asked, waits for a connection, or got an answer about a calculation that stayed as it was.
  expect(owesReport(answer([...built, says("Какой порог взять? ")]))).toBe(false)
  expect(owesReport(answer([...built, call("loginom_connection_required", {}, { metadata: { connectionRequired: true } }), todos("pending")]), done)).toBe(false)
  expect(owesReport(answer([draft, call("loginom_dock_node_read", { operation_id: "look" }, receipt("look"))]), done)).toBe(false)
  // One or two steps of a build that goes step by step: the person looks at each of them. Correcting a step is no other one.
  const added = (...ids: string[]) => ids.map((id) => node(id, "transform.calculator"))
  const again = edit("again", { target: { kind: "existing", type: "transform.calculator", ref: { node_id: "a" } }, parameters: { formula: "a" } })
  const helper = call("loginom_dock_node_delete", { operation_id: "gone", node: { node_id: "b" } }, receipt("gone"))
  expect(owesReport(answer([...added("a", "b"), again, helper]), done)).toBe(false)
  expect(owesReport(answer(added("a", "b", "c")), done)).toBe(true)
  expect(owesReport(answer([...added("a"), save()]), done)).toBe(true)
  expect(owesReport(answer([...added("a"), { ...save(), state: { status: "error", input: {}, error: { message: "RESULT_KEPT" } } }]), done)).toBe(false)
  // A failure at the end is no reason to keep the rules of what was built from the person.
  expect(owesReport(answer([...built, apply({ status: "error", error: { message: "denied" } })]), done)).toBe(true)
})

test("the report of the decisions is no work of its own", () => {
  const stops = answer([says("Черновик сохранён.")])
  // Neither taken nor refused does it send a turn back that has done nothing since, or excuse the open steps.
  expect(steps(answer(open), stops, sentBack, answer([decided()]), stops)).toBeUndefined()
  expect(steps(answer([todos("pending"), decided()]), stops)).toBeUndefined()
  expect(steps(answer([...open, decided({ status: "error", error: { message: "request is empty" } })]), stops)).toEqual(["Шаг 2", "Шаг 3"])
  expect(steps(answer([...open, decided()]), stops)).toEqual(["Шаг 2", "Шаг 3"])
})

test("the reminder asks for the report first and for the whole answer last", () => {
  const text = decisionsReminder(turnOf(answer(built)), { facts: found })
  expect(text).toStartWith("<system-reminder>")
  expect(text).toEndWith("</system-reminder>")
  expect(text.indexOf(decisionsReportTool)).toBeLessThan(text.indexOf("Последним сообщением дай прежний итог целиком"))
  expect(text).toMatch(/те же таблицы, файлы, пояснения и оговорки/)
  for (const { id } of found) expect(text).toContain(id)
})

test("what an earlier turn has answered is not asked again while it reads the same", () => {
  const [acts, rows, orders] = found as [(typeof found)[number], (typeof found)[number], (typeof found)[number]]
  const totals = [{ name: "Потери, руб.", value: "4 351 855,15" }]
  const taken = (id: string, facts: typeof found, value: string) => ({
    ...answer([
      decided({
        metadata: {
          [decisionsMarker]: { version: 1, request: [], decisions: [], data: [], totals: [{ ...totals[0], value }] },
          [decisionsFactsMarker]: facts,
        },
      }),
    ]),
    id,
  })
  const before = (stored: unknown[], turn: unknown[], ...now: typeof found) =>
    decisionsBefore(stored as Messages, [{ type: "user", id: "msg_3", text: "Поправь" }, ...turn] as unknown as Messages, now)
  const first = taken("msg_1", [rows], "1")
  const second = taken("msg_2", [acts], "4 351 855,15")
  expect(before([], [], acts, rows)).toEqual({ facts: [acts, rows] })
  expect(before([first, second], [], acts, rows, orders)).toEqual({ facts: [orders], totals })
  // Another file under the same name, or other counts.
  const newer = { ...acts, text: "43 значения встречаются не один раз, всего в 87 строках из 1 902" }
  expect(before([first, second], [], newer, rows).facts).toEqual([newer])
  // The report of this turn is replaced by the next one, so that one answers for everything again and compares with what
  // the person has read.
  const own = taken("msg_4", [orders], "9")
  expect(before([first, second, own], [own], acts, orders)).toEqual({ facts: [orders], totals })
})

test("the earlier totals come with their values, in the note and in the reminder", () => {
  const totals = [{ name: "Потери, руб.", value: "4 351 855,15" }, { name: "Участков выше нормы", value: "0" }]
  const line = "Прежние итоги: «Потери, руб.» — 4 351 855,15; «Участков выше нормы» — 0; дай их в totals под теми же именами."
  for (const text of [decisionsNote, decisionsReminder]) {
    expect(text(turnOf(), { facts: found, totals })).toContain(line)
    expect(text(turnOf(), { facts: found })).not.toContain("Прежние итоги")
    expect(text(turnOf(), { facts: found, totals: [] })).not.toContain("Прежние итоги")
  }
})

const path = "/user/a.lgp"
const reviewed = { ...answer([call(packageReviewReportTool, { packagePath: path })]), id: "review" }
/** Where these steps read the numbers of a fix: `turn` is the one that reports, `stored` what the conversation had before. */
const readBy = (turn: Part[], ...stored: unknown[]) =>
  numbersRead(stored as Messages, [{ type: "user", id: "ask" }, { ...answer(turn), id: "own" }] as unknown as Messages, path, [])
const set = (id: string) => edit(id, { parameters: { formula: id } })

test("the numbers of the original are read before the first change of the fix, and those of the copy after the last", () => {
  const read = readBy([step("base"), set("first"), step("between"), set("last"), step("check")], reviewed)
  expect(read("base")).toEqual({ original: true, current: false })
  expect(read("between")).toEqual({ original: false, current: false })
  expect(read("check")).toEqual({ original: false, current: true })
  // A change that calculates at once shows its own result, and never the one from before it.
  expect(read("first")).toEqual({ original: false, current: false })
  expect(read("last")).toEqual({ original: false, current: true })
  // Neither a step that failed nor one of nobody.
  expect(readBy([step("base", "FAILED")])("base")).toBeUndefined()
  expect(read("elsewhere")).toBeUndefined()
  // Read once, before a fix that turned out to change no calculation.
  expect(readBy([step("base")])("base")).toEqual({ original: true, current: true })
})

test("a name, a run, blocks and a save do not make the numbers old, and neither does a check node that is gone", () => {
  const name = edit("name", { target: { kind: "existing", type: "transform.calculator", label: "Выручка", ref: { node_id: "total" } }, parameters: {}, inputs: [] })
  const run = edit("run", { parameters: { settings: {} }, inputs: [], finish: "execute" })
  const quiet = [name, run, gather("block", ["parsed", "joined"]), save()]
  expect(readBy([...quiet, step("base"), set("edit"), step("check"), ...quiet])("base")?.original).toBe(true)
  expect(readBy([step("base"), set("edit"), step("check"), ...quiet])("check")?.current).toBe(true)
  // The skill checks a case with a helper node and deletes it after reading.
  const gone = call("loginom_dock_node_delete", { operation_id: "gone", node: { node_id: "helper" } }, receipt("gone"))
  const helper = node("helper", "transform.filter_data", ["total"])
  expect(readBy([step("base"), set("edit"), step("check"), helper, step("case"), gone])("check")?.current).toBe(true)
  expect(readBy([step("base"), set("edit"), step("check"), helper, step("case")])("check")?.current).toBe(false)
  const existing = call("loginom_dock_node_delete", { operation_id: "gone", node: { node_id: "joined" } }, receipt("gone"))
  expect(readBy([step("base"), set("edit"), step("check"), existing])("check")?.current).toBe(false)
})

/** A save of the copy with what its comparison found; without `changed` it was not compared. */
const compared = (id: string, ...changed: string[]) =>
  call("loginom_dock_action_run", { action_key: "package.save_checkpoint", operation_id: id }, {
    metadata: { ...receipt(id).metadata, loginomPackageChanges: { edits: changed.map((guid) => ({ kind: "node_configured", guid, label: "Узел" })) } },
  })
/** Settings for one node that is in the package. */
const setOn = (id: string, node_id: string) => edit(id, { target: { kind: "existing", type: "transform.enrich_data", ref: { node_id } }, parameters: { keys: id } })

test("the numbers after belong to the saved copy: what never reached its file does not make them old", () => {
  // Seen on 28.12: the same settings written again, a save that compared one changed node, then two nodes that were never saved.
  const turn = [step("base"), set("edit"), step("check"), compared("save", "total"), setOn("same", "joined"), compared("again", "total"), node("group", "transform.group_data", ["total"])]
  expect(readBy(turn)("check")).toEqual({ original: false, current: true })
  expect(readBy(turn)("base")).toEqual({ original: true, current: false })
  // The edits in the file count as before, compared or not.
  expect(readBy([step("base"), set("edit"), step("check"), set("more"), save()])("check")?.current).toBe(false)
  expect(readBy([step("base"), set("edit"), step("check"), setOn("other", "joined"), compared("save", "total", "joined")])("check")?.current).toBe(false)
  expect(readBy([step("base"), set("edit"), step("check"), setOn("other", "joined"), save()])("check")?.current).toBe(false)
  // Without a save the file will get what is in the window.
  expect(readBy([step("base"), set("edit"), step("check"), set("more")])("check")?.current).toBe(false)
})

test("a node that was changed and set back does not vouch for what was read between", () => {
  const turn = [step("base"), set("edit"), setOn("there", "joined"), step("between"), setOn("back", "joined"), compared("save", "total")]
  expect(readBy(turn)("between")?.current).toBe(false)
  // The same when the first change was made in an earlier round of the fix.
  const first = { ...answer([step("base"), setOn("there", "joined"), step("then"), compared("save", "joined")]), id: "first" }
  expect(readBy([step("between"), setOn("back", "joined"), compared("again")], reviewed, first)("between")?.current).toBe(false)
})

test("a change that was set back leaves the numbers of the copy as they were, when two saves show the same copy", () => {
  // Seen on 28.12: after the last read an input was moved to a new node and back, with a compared save before and after that.
  const start = [step("base"), set("edit"), node("extra", "research.duplicates", ["orders"]), step("final")]
  const beside = compared("one", "total", "extra")
  const [there, back] = [setOn("there", "block"), setOn("back", "block")]
  const last = compared("two", "total", "extra")
  const current = (...parts: Part[]) => readBy([...start, ...parts])("final")?.current
  expect(current(beside, there, back, last)).toBe(true)
  expect(readBy([...start.slice(0, -1), beside, step("final"), there, back, last])("final")?.current).toBe(true)
  // Not set back, or changed in the copy before and once more since: the comparison says that it is changed, not how.
  expect(current(beside, there, compared("two", "total", "extra", "block"))).toBe(false)
  expect(current(beside, set("again"), last)).toBe(false)
  // Something else is different, or a save does not say what the file has.
  expect(current(beside, there, back, compared("two", "total", "extra", "orders"))).toBe(false)
  expect(current(save(), there, back, last)).toBe(false)
  expect(current(beside, there, back, save())).toBe(false)
  // No save shows the copy as this read saw it.
  expect(readBy([...start, beside, there, step("between"), back, last])("between")?.current).toBe(false)
  expect(current(there, beside, back, last)).toBe(false)
})

test("a change of a connection counts, although the comparison of the copy does not read connections", () => {
  const start = [step("base"), set("edit"), step("check"), compared("one", "total")]
  const current = (...parts: Part[]) => readBy([...start, ...parts, compared("two", "total")])("check")?.current
  const target = { kind: "existing", type: "integration.rest_request", ref: { node_id: "rates" } }
  const rest = (id: string, base_url: string) => edit(id, { target, parameters: { connection: { name: "Курсы", base_url } } })
  const soap = edit("wsdl", { target, parameters: { soap: { connection: { wsdl_url: "https://b.example/?wsdl" } } } })
  const query = edit("query", { target, parameters: { query_parameters: [{ name: "date" }] } })
  expect(current(rest("url", "https://b.example"))).toBe(false)
  expect(current(rest("url", "https://b.example"), rest("back", "https://a.example"))).toBe(false)
  expect(current(soap)).toBe(false)
  expect(current(query)).toBe(true)
  expect(readBy([rest("url", "https://b.example"), step("later"), compared("one")])("later")?.original).toBe(false)
  // The files cannot say that this node still is what it was.
  const told = (checkedBy: string, ...parts: Part[]) =>
    openReport([{ type: "user" }, answer([...parts, compared("save")])] as unknown as Messages, { version: 1, items: [outcome("rates", "fixed", checkedBy)] }, () => ["rates"])
  expect(told("url", rest("url", "https://b.example"))).toBeUndefined()
  expect(told("url", rest("url", "https://b.example"), query)).toBeUndefined()
  expect(told("query", query)).toStartWith("Not finished yet: rates.")
})

test("a save that Loginom refused wrote nothing, one with an unknown outcome or by the application itself may have", () => {
  const saving = (state: Part) => call("loginom_dock_action_run", { action_key: "package.save_checkpoint", operation_id: "late" }, state)
  const outcomeOf = (outcome: string, status: string) =>
    saving({ metadata: { loginom: { v: 1, operationId: "late", state: "settled", status, step: { outcome, retryAvailable: true, persistence: "step_unsaved", save: null } } } })
  const current = (...parts: Part[]) => readBy([step("base"), set("edit"), step("check"), compared("save", "total"), set("more"), ...parts])("check")?.current
  expect(current()).toBe(true)
  expect(current(outcomeOf("not_applied", "NOT_APPLIED"))).toBe(true)
  // Not one save went through, so the file has none of the changes that the numbers after them are of.
  const never = [step("base"), set("edit"), step("check")]
  expect(readBy([...never, outcomeOf("not_applied", "NOT_APPLIED")])("check")).toEqual({ original: false, current: false, unsaved: true })
  expect(readBy(never)("check")).toEqual({ original: false, current: true })
  expect(current(outcomeOf("check_required", "AMBIGUOUS"))).toBe(false)
  expect(current(saving({ status: "error", error: { message: "LOGINOM_CALL_UNCERTAIN" } }))).toBe(false)
  const own = (note: string) =>
    call("loginom_dock_node_read", { operation_id: "look" }, { ...receipt("look"), content: [{ type: "text", text: `{}\n\n${note}` }] })
  expect(current(own("Рабочая копия сохранена автоматически: /ivan/a.lgp. Это не итог."))).toBe(false)
  expect(current(own("Рабочая копия сохранена: /ivan/a.lgp, узлов с прошлого сохранения: 6."))).toBe(false)
  expect(current(own("Автосохранение /ivan/a.lgp не подтверждено (operation_id x)."))).toBe(false)
  expect(current(own("Последнее сохранение: /ivan/a.lgp, 28.12.2026, 15:45. После него изменено узлов: 1"))).toBe(true)
})

test("numbers of a change that is not saved are not those of the copy until it is", () => {
  const turn = [step("base"), set("edit"), compared("save", "total"), set("more"), step("check")]
  expect(readBy(turn)("check")).toEqual({ original: false, current: false, unsaved: true })
  expect(readBy([...turn, compared("again", "total")])("check")).toEqual({ original: false, current: true })
  // Changed once more since, so a save alone does not help.
  expect(readBy([...turn, set("last")])("check")).toEqual({ original: false, current: false })
})

/** A read whose reply holds the rows of a node. */
const rows = (id: string, guid = "sum", label = "Сводка") =>
  call("loginom_dock_node_read", { operation_id: id }, receipt(id, { node: { guid, label, type: "TBGGroupDataEngine" }, ports: [{ index: 0, guid: "port", rowCount: 3, columnCount: 2 }] }))

/** What this turn has read of the result, as the application knows it. */
const knownBy = (turn: Part[]) => resultsRead([{ ...answer(turn), id: "own" }] as unknown as Messages, readBy(turn))

test("a report that calls the numbers unread goes back once, with the steps that have read them", () => {
  const items = [{ findingId: "period", status: "fixed" as const, text: "Весь год", checkedBy: "check" }]
  const untold = (turn: Part[], report: object = { totalsMissing: "До исправления результаты не прочитаны" }) =>
    numbersUntold([{ type: "user", id: "ask" }, { ...answer(turn), id: "own" }] as unknown as Messages, { version: 1, items, ...report }, knownBy(turn))
  const turn = [rows("base"), rows("input", "orders", "Заказы"), set("edit"), rows("check"), compared("save", "total"), node("group", "transform.group_data", ["total"])]
  const both = untold(turn)!
  expect(both).toContain("«Сводка» (beforeBy base, afterBy check)")
  expect(both).toMatch(/Give totals[^]*run nothing/)
  // Read before only: it says nothing of the finished copy.
  expect(both).not.toContain("Заказы")
  // Once: what the card says after that is the application's own.
  expect(untold([...turn, call(packageFixReportTool, {}, { status: "error", error: { message: both } })])).toBeUndefined()

  // The last change is in the file and nothing has read the result since: the way out comes first, and no reason will do instead.
  const late = untold([rows("base"), set("edit"), rows("check"), set("more"), save()])!
  expect(late).toMatch(/^The words and the numbers of the card: read the same numbers of the copy now: run [^.]*new operation_id[^.]*«Сводка» \(node_id sum, beforeBy base\)\. Only if Loginom refuses/)

  // Loginom has refused that very run since the last change, and it may call a paid service: once is enough.
  const failed = call("loginom_dock_node_apply", { operation_id: "run", target: { kind: "existing", ref: { node_id: "SUM" } }, finish: "execute" }, { status: "error", error: { message: "{}" }, ...receipt("run", { status: "FAILED" }) })
  expect(untold([rows("base"), set("edit"), rows("check"), set("more"), save(), failed])).toBeUndefined()
  expect(untold([rows("base"), set("edit"), failed, set("more"), save()])).toBeDefined()
  // The service may have refused a node above the result, and a setting that Loginom did not take ran nothing.
  const above = (finish: string) => call("loginom_dock_node_apply", { operation_id: "run", target: { kind: "existing", ref: { node_id: "rates" } }, finish }, { status: "error", error: { message: "{}" }, ...receipt("run", { status: "FAILED" }) })
  expect(untold([rows("base"), set("edit"), rows("check"), set("more"), save(), above("execute")])).toBeUndefined()
  expect(untold([rows("base"), set("edit"), rows("check"), set("more"), save(), above("done")])).toBeDefined()
  // An agent that gave totals and was told there what to do without a read after the change is not sent back for its reason.
  const stale = call(packageFixReportTool, {}, { status: "error", error: { message: `«Сводка» (check): ${refusedRead}.` } })
  expect(untold([rows("base"), set("edit"), rows("check"), set("more"), save(), stale])).toBeUndefined()

  // Nothing was read of the original, no rows came, no step changed the calculation, or no finding did.
  expect(untold([rows("base"), save()])).toBeUndefined()
  expect(untold([set("edit"), rows("check"), save()])).toBeUndefined()
  expect(untold([step("base"), set("edit"), step("check"), save()])).toBeUndefined()
  expect(untold(turn, { totals: [] })).toBeUndefined()
  expect(untold(turn, { totalsMissing: "Не считал", items: [{ ...items[0]!, status: "failed" }] })).toBeUndefined()
})

test("a reason is left out only when the agent itself has named the read that it denies", () => {
  const turn = (...reports: Part[]) => [rows("base"), set("edit"), rows("check"), set("more"), save(), ...reports]
  const named = call(packageFixReportTool, { totals: [{ name: "Долг", before: "1", after: "2", beforeBy: "base", afterBy: "check" }] }, { status: "error", error: { message: "" } })
  const denied = (phrase: string, ...reports: Part[]) =>
    numbersDenied([{ ...answer(turn(...reports)), id: "own" }] as unknown as Messages, phrase, knownBy(turn(...reports)))
  for (const phrase of [
    "До исправления не прочитаны результаты исходного пакета: рабочая копия уже содержала изменения.",
    "Числа до правок исходного пакета недоступны: рабочая копия уже содержала изменения.",
    "The original numbers were not read",
  ]) {
    expect(denied(phrase, named)).toBe(true)
    // Another node may hold the main numbers.
    expect(denied(phrase)).toBe(false)
  }
  for (const phrase of ["Сервис курсов недоступен: сравнить с исходным расчётом нельзя", "В копии числа не посчитаны: сервис не ответил; до правок долг был 5 млн",
    "Результат копии не получен, исходные числа прочитаны", "The rate service is unavailable, only the original result was read", "Сервис курсов не ответил", "Прежние числа прочитаны, новые не прочитаны: узел заперт", "Числа после правок не прочитаны", "Не прочитаны ни до правок, ни после"])
    expect(denied(phrase, named)).toBe(false)
})

test("the card says which nodes were read by what the steps show", () => {
  const read = (...parts: Part[]) => numbersRecord(knownBy(parts))
  expect(read(rows("base"), rows("input", "orders", "Заказы"), set("edit"), rows("check"), set("more"), save())).toEqual({ nodes: ["Сводка", "Заказы"], after: false })
  // Read both times, only the node that was counts.
  expect(read(rows("base"), rows("input", "orders", "Заказы"), set("edit"), rows("check"), save())).toEqual({ nodes: ["Сводка"], after: true })
  // Nothing of the original was read, so the application knows no better than the agent.
  expect(read(set("edit"), rows("check"), save())).toBeUndefined()
  expect(read(step("base"), set("edit"), save())).toBeUndefined()
})

test("numbers from before a change that the report calls done and the file does not have are not those of the copy", () => {
  const read = (turn: Part[], ...items: { status: "fixed" | "unchecked" | "failed"; checkedBy?: string; findingId?: string }[]) =>
    numbersRead([], [{ type: "user", id: "ask" }, { ...answer(turn), id: "own" }] as unknown as Messages, path,
      items.map((item) => ({ findingId: "period", text: "Что вышло", ...item })))("check")
  const turn = [step("base"), set("edit"), step("check"), compared("save", "total"), setOn("more", "joined")]
  const first = { status: "fixed" as const, checkedBy: "check" }
  // The next save puts that change into the file, and the card would have the numbers of a copy that is no longer there.
  expect(read(turn, first, { status: "fixed", checkedBy: "more" })).toEqual({ original: false, current: false, behind: true })
  expect(read([...turn, step("refused", "FAILED")], first, { status: "unchecked", checkedBy: "refused" })).toMatchObject({ current: false, behind: true })
  // Once it is saved, the comparison tells whether it changed anything.
  expect(read([...turn, compared("again", "total", "joined")], first, { status: "fixed", checkedBy: "more" })).toEqual({ original: false, current: false })
  expect(read([...turn, compared("again", "total")], first, { status: "fixed", checkedBy: "more" })).toEqual({ original: false, current: true })
  // Seen on 28.12: what came after the save failed, and the numbers of the saved copy stand. So with a name given last.
  expect(read([...turn, step("refused", "FAILED")], first, { status: "failed", checkedBy: "refused" })).toEqual({ original: false, current: true })
  expect(read([...turn, step("name")], first, { status: "fixed", checkedBy: "name", findingId: "tidy-scheme" })).toEqual({ original: false, current: true })
})

test("a change whose calculation was stopped is in the copy, so one read cannot stand for before and after it", () => {
  const reply = (id: string, status?: string) =>
    `Заметка\n\n${JSON.stringify({ result_version: "user-v1", operation_id: id, status: "FAILED", ...(status && { configuration: { status } }) })}\n\nЕщё одна`
  const failed = (id: string, text: string) =>
    edit(id, { parameters: { formula: id } }, "transform.calculator", { status: "error", error: { message: text }, ...receipt(id, { status: "FAILED" }) })
  const at = (...parts: Part[]) => readBy([step("base"), ...parts, step("later")])
  const both = (...parts: Part[]) => [at(...parts)("base"), at(...parts)("later")]
  const changed = [{ original: true, current: false }, { original: false, current: true }]
  const same = [{ original: true, current: true }, { original: true, current: true }]
  expect(both(failed("stopped", reply("stopped", "applied")))).toEqual(changed)
  // The step ran on, and the call that stopped or released it has the settings in its reply.
  const started = edit("long", { parameters: { formula: "a" } }, "transform.calculator", receipt("long", { state: "running", status: undefined }))
  const stop = call("loginom_dock_node_stop", { operation_id: "long" }, { status: "error", error: { message: reply("long", "applied") }, ...receipt("long", { status: "FAILED" }) })
  expect(both(started, stop)).toEqual(changed)
  const released = JSON.stringify({ operation_id: "long", status: "SUCCEEDED", output: { original_outcome: { status: "FAILED", output: { configuration: { status: "applied" } } } } })
  expect(both(started, call("loginom_dock_operation_recover", { operation_id: "long" }, { content: [{ type: "text", text: released }] }))).toEqual(changed)
  // The application lost the reply of the step, and only a look at it tells what came of it.
  const lost = failed("lost", "LOGINOM_CALL_UNCERTAIN")
  const look = (status: string, effect_possible = true) => call("loginom_dock_operation_inspect", { operation_id: "lost" }, { content: [{ type: "text",
    text: JSON.stringify({ operation_id: "lost", status: "SUCCEEDED", output: { outcome: { status: "FAILED", output: { configuration: { status }, effect_possible } } } }) }] })
  expect(both(lost, look("applied"))).toEqual(changed)
  // Loginom does not say whether it took the settings; unless the step did nothing at all, the node may have them.
  expect(both(lost, look("unknown"))).toEqual(changed)
  expect(both(lost, look("unknown", false))).toEqual(same)
  // The settings were dropped with their window, and the links made before it was opened stay.
  const linked = (change: Part) => edit("half", { parameters: { formula: "a" }, ...change }, "transform.calculator", { status: "error", error: { message: reply("half", "discarded") }, ...receipt("half", { status: "FAILED" }) })
  for (const change of [{ inputs: [{ source: { node_id: "extra" }, input: 0 }] }, { variable_inputs: [{ source: { node_id: "extra" } }] }, { remove_inputs: [{ input: 0 }] }])
    expect(both(linked(change))).toEqual(changed)
  // «Группировка» and «Кросс-таблица» need their input named again: a link that was there already is no change.
  const standing = (effect_possible: boolean) => JSON.stringify({ operation_id: "half", status: "FAILED", effect_possible: true, configuration: { status: "discarded" }, phases: [{ phase: "target", effect_possible }] })
  const repeated = (text: string) => edit("half", { inputs: [{ source: { node_id: "extra" }, input: 0 }], parameters: { formula: "a" } }, "transform.group_data", { status: "error", error: { message: text }, ...receipt("half", { status: "FAILED" }) })
  expect(both(repeated(standing(false)))).toEqual(same)
  expect(both(repeated(standing(true)))).toEqual(changed)
  // The settings did not reach the node, or belong to another step.
  for (const text of [reply("bad"), reply("bad", "discarded"), reply("other", "applied"), "LOGINOM_CALL_BUSY"])
    expect(both(failed("bad", text))).toEqual(same)
})

test("what the person changed in the copy between two rounds of a fix is in the numbers read after it", () => {
  const drawn = { kind: "link_added", link: { source: "a", output: "o", target: "b", input: "i" }, sourceLabel: "A", targetLabel: "B" }
  const node = { guid: "a", label: "A", from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }
  const seen = (edits: Part[], omitted = 0) => ({ manualEdits: { edits, omitted } })
  const looked = (id: string, edits: Part[], omitted = 0) => call("loginom_dock_node_read", { operation_id: id }, receipt(id, seen(edits, omitted)))
  const prepared = opened("fix", "/ivan/a.lgp", "/ivan/a — правка агента.lgp")
  // The first step after the person's message tells of it. The round before that changed nothing itself.
  const first = { ...answer([prepared, step("base")]), id: "first" }
  const read = readBy([looked("look", [drawn]), step("late"), set("edit"), step("check")], reviewed, first)
  expect(read("base")?.original).toBe(true)
  expect(read("look")?.original).toBe(false)
  expect(read("late")?.original).toBe(false)
  expect(read("check")?.current).toBe(true)
  // The reply of that step was lost, and the call that waited for it tells instead.
  const started = call("loginom_dock_node_read", { operation_id: "long" }, { status: "error", error: { message: "LOGINOM_RUNTIME_TIMEOUT" } })
  const waited = call("loginom_dock_node_wait", { operation_id: "long" }, receipt("long", seen([drawn])))
  expect(readBy([started, waited], reviewed, first)("long")).toMatchObject({ original: false, current: true })
  // A name and a place change no number, and of what did not fit into the reply nothing is known.
  for (const quiet of [looked("look", [{ kind: "node_moved", ...node }, { kind: "node_renamed", guid: "a", from: "A", to: "B" }]), looked("look", [{ kind: "node_moved", ...node }], 30)])
    expect(readBy([quiet, step("late"), set("edit")], reviewed, first)("late")?.original).toBe(true)
  // Seen before the fix opened its copy, in the window that stood open then.
  const before = readBy([looked("old", [drawn]), prepared, step("base"), set("edit"), step("check")], reviewed)
  expect([before("base")?.original, before("check")?.current]).toEqual([true, true])
  const opening = call("loginom_dock_prepare", { operation_id: "fix" }, { ...(prepared.state as Part), metadata: { loginom: { ...((prepared.state as { metadata: { loginom: Part } }).metadata.loginom), ...seen([drawn]) } } })
  expect(readBy([opening, step("base"), set("edit")], reviewed)("base")?.original).toBe(true)
})

test("a further round has the numbers of the original from the first one, and reads those of the copy again", () => {
  const first = { ...answer([step("base"), set("edit"), step("check")]), id: "first" }
  const read = readBy([step("late"), set("more"), step("again")], reviewed, first)
  expect(read("base")).toEqual({ original: true, current: false })
  // The copy had the edits of the first round by then.
  expect(read("late")?.original).toBe(false)
  expect(read("again")?.current).toBe(true)
  // Nothing changed since, but the person may have worked in Loginom between the turns.
  expect(readBy([step("look")], reviewed, first)("check")?.current).toBe(false)
  // What was changed before the review is no part of this fix.
  expect(readBy([step("base"), set("edit")], { ...answer([set("built")]), id: "chat" }, reviewed)("base")?.original).toBe(true)
  // A repeated operation_id brings the earlier result back, not the numbers of now.
  expect(readBy([set("edit"), step("check")], reviewed, first)("check")?.current).toBe(false)
  // Neither is what was read before it: the person may have changed the package since.
  expect(readBy([set("edit")], { ...answer([step("base")]), id: "chat" }, reviewed)("base")).toBeUndefined()
  // A run that began before the edit and was waited for after it shows what was there before.
  const started = call("loginom_dock_node_read", { operation_id: "long" }, { metadata: { loginom: { v: 1, operationId: "long", state: "running" } } })
  const waited = call("loginom_dock_node_wait", { operation_id: "long" }, receipt("long"))
  expect(readBy([started, set("edit"), waited])("long")).toEqual({ original: true, current: false })
})

/** A package opened in Loginom, as the reply says it: by its file, as a copy to edit, or as a draft without a file. */
const opened = (id: string, path: string | null, copy?: string) =>
  call("loginom_dock_prepare", { operation_id: id }, {
    content: [{ type: "text", text: JSON.stringify({ prepared: true, workspace: { document_id: "doc", package_ref: { path: copy ?? path, persisted: path !== null } } }) + "\n\nЗаметка" }],
    metadata: { loginom: { v: 1, operationId: id, state: "settled", ...(copy && { agentCopy: { originalPath: path, path: copy } }) } },
  })
const saveAs = (path: string) =>
  call("loginom_dock_action_run", { action_key: "package.save_as", operation_id: "as", parameters: { path } }, receipt("as"))
const chat = (...parts: Part[]) => ({ ...answer(parts), id: "chat" })
/** The fix itself: Loginom names the account's folder by its login, the review by «/user». */
const fixing = [opened("fix", "/ivan/a.lgp", "/ivan/a — правка агента.lgp"), step("base"), set("edit"), step("check")]

test.each([
  ["a copy of another package", [opened("other", "/ivan/b.lgp", "/ivan/b — правка агента.lgp"), set("chat")]],
  ["another package itself", [opened("other", "/ivan/b.lgp"), set("chat")]],
  ["a new draft", [opened("other", null), node("sales", "imports.text"), node("total", "transform.group_data", ["sales"])]],
  ["a new draft saved to its own file", [opened("other", null), node("sales", "imports.text"), saveAs("/user/b.lgp"), set("chat")]],
])("work on %s between the review and the fix leaves the numbers of the original as they were", (_told, parts) => {
  const read = readBy(fixing, reviewed, chat(...parts, step("theirs")))
  expect(read("base")).toEqual({ original: true, current: false })
  expect(read("check")).toEqual({ original: false, current: true })
  // What was read there is no number of this package.
  expect(read("theirs")).toBeUndefined()
})

test("a copy is known by its original when only the text of the reply names it", () => {
  const prepared = { prepared: true, workspace: { package_ref: { path: "/ivan/a — правка агента.lgp" } }, agent_copy: { originalPath: "/ivan/a.lgp" } }
  const told = call("loginom_dock_prepare", { operation_id: "own" }, { content: [{ type: "text", text: JSON.stringify(prepared) }] })
  expect(readBy([step("late"), set("edit")], reviewed, chat(told, set("chat")))("late")).toEqual({ original: false, current: false })
})

test.each([
  ["the copy of this package", [reviewed, chat(opened("own", "/ivan/a.lgp", "/ivan/a — правка агента.lgp"), set("chat"))]],
  ["a copy opened before the review", [{ ...answer([opened("own", "/ivan/a.lgp", "/ivan/a — правка агента.lgp")]), id: "early" }, reviewed, chat(set("chat"))]],
  ["a draft that took the place of this package", [reviewed, chat(opened("own", null), saveAs("/user/a.lgp"), set("chat"))]],
  // The application saves a draft by itself, so the package under review may be the draft that stood open.
  ["a draft that was open by the review", [{ ...answer([opened("own", null)]), id: "early" }, reviewed, chat(set("chat"))]],
  ["a package that no step names", [reviewed, chat(set("chat"))]],
  ["a package that did not open for sure", [reviewed, chat(opened("other", "/ivan/b.lgp"), call("loginom_dock_prepare", {}, { status: "error", error: { message: "LOGINOM_CALL_UNCERTAIN" } }), set("chat"))]],
])("a change of %s before the fix still takes the numbers of the original away", (_told, stored) => {
  expect(readBy(fixing, ...stored)("base")?.original).toBe(false)
})

test("a conversation that goes on from another one makes a copy of the copy, and it is still this package", () => {
  const first = { ...answer(fixing), id: "first" }
  const read = readBy([opened("fork", "/ivan/a — правка агента.lgp", "/ivan/a — правка агента 2.lgp"), step("late"), set("more"), step("again")], reviewed, first)
  expect(read("base")?.original).toBe(true)
  expect(read("late")?.original).toBe(false)
  expect(read("again")?.current).toBe(true)
})

const plannedFix = (...ids: string[]) => ({
  version: 1 as const, reviewTurnID: "msg_review", packagePath: path, packageName: "a", mode: "batch" as const, customItems: [],
  selected: ids.map((findingId) => ({ findingId, title: `Пункт ${findingId}` })),
})
const noteOf = (ids: string[], ...stored: unknown[]) => fixNote(plannedFix(...ids), stored as Messages)

test("a report whose numbers the saved copy no longer gives is asked for once more", () => {
  const record = (numbers: object) => ({
    version: 1, reviewTurnID: "msg_review", packagePath: path,
    items: [{ findingId: "period", status: "fixed", text: "Весь год", checkedBy: "check" }], ...numbers,
  })
  const told = (afterBy: string) =>
    report({ metadata: { [packageFixMarker]: record({ totals: [{ name: "Выручка", before: "1", after: "2", beforeBy: "base", afterBy }] }) } })
  const old = (parts: Part[], ...rest: unknown[]) =>
    fixNumbersOld([], [{ type: "user", id: "ask" }, { ...answer(parts), id: "own" }, ...rest] as unknown as Messages, path)
  const start = [step("base"), set("edit"), step("check"), compared("save", "total"), told("check")]
  expect(old(start)).toBe(false)
  // Not in the file, the copy still gives them; saved, it does not. So with a change left unsaved before the report.
  expect(old([...start, set("more")])).toBe(false)
  expect(old([...start, set("more"), compared("again", "total")])).toBe(true)
  const left = [step("base"), set("edit"), step("check"), compared("save", "total"), setOn("half", "joined"), told("check")]
  expect(old(left)).toBe(false)
  expect(old([...left, compared("again", "total", "joined")])).toBe(true)
  expect(old([...left, compared("again", "total")])).toBe(false)
  // The last report counts, one without numbers has none to be old, and the reminder comes once.
  expect(old([...start, set("more"), step("look"), compared("again", "total"), told("look")])).toBe(false)
  expect(old([...start.slice(0, -1), report({ metadata: { [packageFixMarker]: record({ totalsMissing: "Сервис не ответил" }) } }), set("more"), compared("again", "total")])).toBe(false)
  expect(old([...start, set("more"), compared("again", "total")], { type: "synthetic", text: "", metadata: { source: fixNumbersSource } })).toBe(false)
})

test("the note of a fix asks for the numbers of the original once, and names what an earlier round already told", () => {
  const note = noteOf(["period", "tidy-scheme"], reviewed)
  expect(note).toContain("period — Пункт period\ntidy-scheme — Пункт tidy-scheme\n")
  expect(note).toMatch(/Before the first edit[^]*main numbers of the result[^]*run the copy once for them[^]*external service/)
  // Live 28.12: such a run waited for a request for five minutes, and the whole fix was lost with it.
  expect(note).toMatch(/two minutes at most[^.]*loginom_dock_node_stop[^.]*totalsMissing[^.]*edits go on/)
  expect(note).toMatch(/already read[^]*no other run/)
  // Nothing is calculated for the look of the diagram.
  expect(noteOf(["tidy-scheme", "group-blocks"], reviewed)).not.toMatch(/numbers|Before the first edit/)

  const total = { name: "Выручка", before: "4 118", after: "12 640", beforeBy: "base", afterBy: "check" }
  const record = {
    version: 1 as const, reviewTurnID: "msg_review", packagePath: path, totals: [total],
    items: [{ findingId: "period", status: "unchecked" as const, text: "Не прочитан", before: "за прошлый месяц", after: "за весь год" }],
  }
  // As the conversation keeps it: what is undefined here is absent there.
  const accepted = (change: object = {}) =>
    answer([report({ metadata: { [packageFixMarker]: JSON.parse(JSON.stringify({ ...record, ...change })) } })])
  const further = noteOf(["period", "naming"], reviewed, accepted(), answer([report(refused)]))
  expect(further).toContain("period — Пункт period; before, as reported earlier: «за прошлый месяц»\nnaming — Пункт naming\n")
  expect(further).toContain("«Выручка» — 4 118 (beforeBy base)")
  expect(further).not.toMatch(/run the copy once/)
  expect(noteOf(["period"], reviewed, accepted({ reviewTurnID: "other" }))).not.toContain("reported earlier")

  // An earlier round changed the copy and told no numbers: a run would call the service again and show nothing of the original.
  const late = noteOf(["period"], reviewed, accepted({ totals: undefined, totalsMissing: "Сервис не ответил" }))
  expect(late).not.toMatch(/run the copy once/)
  expect(late).toMatch(/already has edits[^]*run nothing for them[^]*totalsMissing/)
  // It changed nothing: the copy still is the original.
  const failed = { findingId: "period", status: "failed" as const, text: "Loginom отказал" }
  expect(noteOf(["period"], reviewed, accepted({ totals: undefined, items: [failed] }))).toMatch(/run the copy once/)
})

test("the note asks for no run when the copy was edited without a report, and for one when another package was", () => {
  const own = opened("own", "/ivan/a.lgp", "/ivan/a — правка агента.lgp")
  // A round that broke off, or a request in the chat about this very package.
  const edited = noteOf(["period"], reviewed, chat(own, set("chat")))
  expect(edited).toMatch(/already has edits[^]*run nothing for them[^]*totalsMissing/)
  expect(edited).not.toMatch(/run the copy once/)
  expect(noteOf(["period"], reviewed, chat(opened("other", "/ivan/b.lgp"), set("chat")))).toMatch(/run the copy once/)
  expect(noteOf(["period"], { ...answer([own, set("early")]), id: "early" }, reviewed)).toMatch(/run the copy once/)
})

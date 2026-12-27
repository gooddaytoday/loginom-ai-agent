import { expect, test } from "bun:test"
import { packageFixReportTool } from "../src/package-review-contract"
import {
  blocksLeftSource, blocksOwed, blocksReminder, blocksSource, calledOffReminder, calledOffSource, calledOffSteps, fixReportOwed, fixReportSource, openReport, reviewReportOwed, reviewReportSource, unfinishedReminder,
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

import { expect, test } from "bun:test"
import { packageFixReportTool } from "../src/package-review-contract"
import {
  calledOffReminder, calledOffSource, calledOffSteps, fixReportOwed, fixReportSource, uncheckedReport, unfinishedReminder,
  unfinishedSource, unfinishedSteps, untriedReport,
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

test("blocks that broke off are not sent back for a check: it would run the requests and scripts before their nodes", () => {
  const blocks = { findingId: "group-blocks", status: "unchecked" as const, text: "собрал 2 блока из 3, дальше связь с Loginom прервалась" }
  expect(uncheckedReport([], { version: 1, items: [blocks] })).toBeUndefined()
  const period = { findingId: "period", status: "unchecked" as const, text: "Итог не прочитан" }
  expect(uncheckedReport([], { version: 1, items: [period, blocks] })).not.toContain("group-blocks")
})

test("names of nodes are never sent back for a check: nothing is run for them", () => {
  const names = { findingId: "tidy-scheme", checkedBy: "op-read" }
  const refused = { ...names, status: "fixed" as const, text: "13 узлов получили понятные названия, одному Loginom не дал сменить." }
  const broken = { ...names, status: "unchecked" as const, text: "переименовал 9 узлов из 14, дальше связь с Loginom прервалась" }
  expect(uncheckedReport([], { version: 1, items: [refused] })).toBeUndefined()
  expect(uncheckedReport([], { version: 1, items: [broken] })).toBeUndefined()

  const period = { findingId: "period", status: "unchecked" as const, text: "Итог не прочитан" }
  const back = uncheckedReport([], { version: 1, items: [period, broken] })!
  expect(back).toContain("period")
  expect(back).not.toContain("tidy-scheme")
  // Sent back for the fix, the names finished meanwhile need no step begun after that.
  const sent = answer([call(packageFixReportTool, { items: [period, broken] }, { status: "error", error: { message: back } })])
  expect(uncheckedReport([sent] as unknown as Messages, { version: 1, items: [period, refused] })).toBeUndefined()
})

const outcome = (findingId: string, status: "fixed" | "unchecked" | "failed", checkedBy?: string) =>
  ({ findingId, status, text: "Правка в копию не внесена.", ...(checkedBy && { checkedBy }) })
type Outcome = ReturnType<typeof outcome>
const untried = (items: Outcome[], ...messages: unknown[]) =>
  untriedReport([{ type: "user", text: "Исправь" }, ...messages] as Messages, { version: 1, items })
const notYet = (items: Outcome[], error: string) =>
  answer([call(packageFixReportTool, { version: 1, items }, { status: "error", error: { message: error } })])
const step = (operationId: string, status: string) =>
  call("loginom_dock_node_wait", { operation_id: operationId }, { metadata: { loginom: { v: 1, operationId, state: "settled", status } } })

test("an edit the person chose is not reported as failed before it was tried", () => {
  // One finding of three was fixed, nothing went wrong, and the other two were waved off.
  const items = [outcome("first", "fixed", "a"), outcome("second", "failed"), outcome("third", "failed")]
  const back = untried(items, answer([apply()]))!
  expect(back).toContain("second, third")
  expect(back).not.toContain("first")
  // The refused report is no accepted one: the turn still owes it.
  expect(owed(answer([apply()]), notYet(items, back), answer([says("Исправил 1 из 3.")]))).toBe(true)
  // The work goes on item by item: each one done brings the rest back again.
  const next = [outcome("first", "fixed", "a"), outcome("second", "fixed", "b"), outcome("third", "failed")]
  expect(untried(next, answer([apply()]), notYet(items, back), answer([apply()]))).toContain("third")
  // Waving them off again without a step is asked about once more, then the card has to show something.
  expect(untried(items, answer([apply()]), notYet(items, back))).toContain("second, third")
  expect(untried(items, answer([apply()]), notYet(items, back), notYet(items, back))).toBeUndefined()
})

test("an edit that was tried and did not work is reported as failed", () => {
  const items = [outcome("first", "fixed", "a"), outcome("second", "failed", "b")]
  expect(untried(items, answer([apply(), step("b", "NOT_APPLIED"), apply()]))).toBeUndefined()
  // A step that went well proves no failure.
  expect(untried(items, answer([apply(), step("b", "SUCCEEDED")]))).toContain("second")
  // Tried after the first refusal, with a result that was not the wanted one: nothing in Loginom refused.
  const back = untried(items, answer([apply()]))!
  expect(untried(items, answer([apply()]), notYet(items, back), answer([apply()]))).toBeUndefined()
  // Loginom is gone, or the turn was already reminded of its report.
  expect(untried(items, answer([apply(), apply({ status: "error", error: { message: "LOGINOM_CALL_UNCERTAIN" } })]))).toBeUndefined()
  expect(untried(items, answer([apply()]), { type: "synthetic", text: "", metadata: { source: fixReportSource } })).toBeUndefined()
  expect(untried([outcome("first", "fixed", "a"), outcome("second", "unchecked")], answer([apply()]))).toBeUndefined()
})

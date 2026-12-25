import { expect, test } from "bun:test"
import { unfinishedReminder, unfinishedSource, unfinishedSteps } from "../src/unfinished"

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

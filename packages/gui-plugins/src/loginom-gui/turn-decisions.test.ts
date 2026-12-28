import { expect, test } from "bun:test"
import { decisionsMarker, decisionsReportTool, type DecisionsRecord } from "@loginom-ai-agent/loginom-agent/decisions"
import { turnDecisions } from "./turn-decisions"

const report = (fields: Partial<DecisionsRecord> = {}): DecisionsRecord => ({
  version: 1,
  request: [{ text: "Посчитать потери по филиалам", status: "done" }],
  decisions: [],
  data: [],
  totals: [{ name: "Потери", value: "4 683 099,30" }],
  ...fields,
})

const call = (record: DecisionsRecord | { version: number }, status = "completed") => ({
  type: "tool",
  name: decisionsReportTool,
  state: { status, metadata: { [decisionsMarker]: record } },
})

const turn = (...content: ReturnType<typeof call>[]) => turnDecisions(content.map((part, index) => ({ id: `msg_${index}`, content: [part] })))

const chosen = (text: string) => ({ text, effect: "result" as const })

const minor = (text: string) => ({ text, effect: "detail" as const })

const total = (name: string) => ({ name, before: "4 351 855,15", after: "4 683 099,30" })

test("the last accepted record speaks for the turn", () => {
  const first = report({ decisions: [chosen("Возвраты вычел")] })
  const second = report({ decisions: [chosen("Возвраты не вычитал")] })

  expect(turn(call(first), call(second))?.lines).toEqual(["Возвраты не вычитал"])
  expect(turn(call(first), call(second, "error"))?.lines).toEqual(["Возвраты вычел"])
  expect(turn(call(first), call(second, "running"))?.lines).toEqual(["Возвраты вычел"])
  expect(turn(call(first), call({ version: 2 }))?.lines).toEqual(["Возвраты вычел"])
})

test("a turn with nothing to tell has no section", () => {
  expect(turnDecisions([{ id: "msg", content: [{ type: "text" }] }])).toBeUndefined()
  expect(turn(call(report()))).toBeUndefined()
  // Without a change there is nothing for the conclusion to be about.
  expect(turn(call(report({ conclusion: "Лидер прежний" })))).toBeUndefined()
})

test("three lines are in sight, the rest are behind the button", () => {
  const view = turn(call(report({
    request: [{ text: "Взять курс на дату акта", status: "not_done" }],
    decisions: [chosen("Спорные акты браком не считал"), minor("Суммы округлил до копеек"), chosen("Переписанные акты посчитал дважды")],
    data: [{ fact: "empty", text: "Без цены 12 строк, взял ноль", effect: "result" }],
    question: "Считать спорные акты браком?",
  })))

  expect(view).toEqual({
    changes: [],
    conclusion: undefined,
    lines: ["Взять курс на дату акта", "Спорные акты браком не считал", "Переписанные акты посчитал дважды"],
    question: "Считать спорные акты браком?",
    rest: { label: "moreDecisions", changes: [], lines: ["Без цены 12 строк, взял ноль", "Суммы округлил до копеек"] },
  })
})

test("details alone wait behind the button", () => {
  expect(turn(call(report({ decisions: [minor("Суммы округлил до копеек")] })))).toMatchObject({
    lines: [],
    rest: { label: "decisions", lines: ["Суммы округлил до копеек"] },
  })
})

test("a corrected result names three totals, and its conclusion even when none changed", () => {
  const view = turn(call(report({ changes: ["Потери", "Брак", "Возвраты", "Списания"].map(total), conclusion: "Лидер прежний" })))

  expect(view?.changes.map((item) => item.name)).toEqual(["Потери", "Брак", "Возвраты"])
  expect(view?.rest?.label).toBe("moreTotals")
  expect(view?.rest?.changes.map((item) => item.name)).toEqual(["Списания"])
  expect(view?.conclusion).toBe("Лидер прежний")
  // A number stays on one line of a narrow window.
  expect(view?.changes[0]?.before).toBe("4\u00a0351\u00a0855,15")

  expect(turn(call(report({ changes: [], conclusion: "Лидер прежний" })))).toMatchObject({ changes: [], conclusion: "Лидер прежний" })
  expect(turn(call(report({ changes: [] })))).toBeUndefined()
})

test("one button opens hidden totals and decisions together", () => {
  const changes = ["Потери", "Брак", "Возвраты", "Списания"].map(total)

  expect(turn(call(report({ changes, decisions: [minor("Суммы округлил до копеек")] })))?.rest).toMatchObject({
    label: "more",
    changes: [{ name: "Списания" }],
    lines: ["Суммы округлил до копеек"],
  })
  expect(turn(call(report({ decisions: [chosen("Возвраты вычел")] })))?.rest).toBeUndefined()
})

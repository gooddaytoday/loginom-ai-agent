import { expect, test } from "bun:test"
import { Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { Schema } from "effect"
import { dict } from "./i18n/ru"
import {
  initialVerification,
  transitionVerification,
  turnStopped,
  verificationAttempt,
  verificationList,
  verificationVerdict,
  verificationView,
  type State,
} from "./app-verified-machine"

const report = Schema.decodeUnknownSync(Report)({
  facts: [],
  notVerified: [
    {
      reason: "noSavedFileReadReceipt",
      status: "unconfirmed",
      call: { messageID: "assistant", toolCallID: "save" },
    },
  ],
})

test("retries a failed verification once and ignores results from the previous request", () => {
  let state: State = initialVerification

  expect(verificationAttempt(state)).toBe(1)
  expect(transitionVerification(state, { type: "retry" })).toBe(state)

  state = transitionVerification(state, { type: "failed", attempt: 1 })

  expect(verificationView(state)).toEqual({ failed: true, report: undefined })
  expect(verificationAttempt(state)).toBeUndefined()

  state = transitionVerification(state, { type: "retry" })

  expect(verificationAttempt(state)).toBe(2)
  expect(verificationView(state)).toEqual({ failed: false, report: undefined })
  expect(transitionVerification(state, { type: "retry" })).toBe(state)
  expect(transitionVerification(state, { type: "loaded", attempt: 1, report })).toBe(state)
  expect(transitionVerification(state, { type: "failed", attempt: 1 })).toBe(state)

  state = transitionVerification(state, { type: "loaded", attempt: 2, report })

  expect(verificationView(state)).toEqual({ failed: false, report })
  expect(verificationAttempt(state)).toBeUndefined()
  expect(transitionVerification(state, { type: "failed", attempt: 2 })).toBe(state)
})

test("closing the turn clears the request and ignores a late reply", () => {
  const state = transitionVerification(initialVerification, { type: "disposed" })

  expect(verificationAttempt(state)).toBeUndefined()
  expect(verificationView(state)).toEqual({ failed: false, report: undefined })
  expect(transitionVerification(state, { type: "loaded", attempt: 1, report })).toBe(state)
  expect(transitionVerification(state, { type: "retry" })).toBe(state)
})

const call = { messageID: "assistant", toolCallID: "call" }
const source = { operationId: "operation", ...call }
const read = (rowsRead: number) => ({ kind: "tableRead", port: 0, portGuid: "port", rowsRead, rowCount: 5 })
const run = { kind: "executed", executionId: "run", scope: "activeWorkflow" }
const file = (workflowGuidMatch: boolean | null) => ({
  kind: "savedFileRead",
  nodeCount: 3,
  scope: "package",
  workflowGuidMatch,
  file: { mtime: "2026-01-01T00:00:00.000Z", size: 1, hash: "a".repeat(64) },
})
const unconfirmed = (reason: string) => ({ reason, status: "unconfirmed", call })
const never = (reason: string) => ({ reason, status: "notRequested" })

function checked(evidence: object[], notVerified: object[] = []) {
  return Schema.decodeUnknownSync(Report)({
    facts: evidence.map((item) => ({ evidence: item, source })),
    // The application always reports that the saved version was not run.
    notVerified: [...notVerified, never("noSavedVersionExecutionReceipt")],
  })
}

test.each([
  ["everything read matches", checked([run, read(5), file(true)], [never("noSaveReceipt")]), "ok"],
  ["rows beyond the sample", checked([run, read(0)], [unconfirmed("unreadTableRows")]), "rows"],
  ["a run without receipt beside a confirmed one", checked([run, read(5)], [unconfirmed("noExecutionReceipt")]), "someRuns"],
  ["no run confirmed at all", checked([read(5)], [unconfirmed("noExecutionReceipt")]), "noRunReceipt"],
  ["table not confirmed", checked([run], [unconfirmed("noTableReadReceipt")]), "noTableReceipt"],
  ["save not confirmed", checked([run, read(5)], [unconfirmed("noSaveReceipt")]), "noSaveReceipt"],
  ["graph not read again", checked([run, read(5)], [unconfirmed("noReopenedGraphReadReceipt")]), "noReopenReceipt"],
  ["saved file not read", checked([run, read(5)], [unconfirmed("noSavedFileReadReceipt")]), "noFileReceipt"],
  ["only a failed check", checked([], [unconfirmed("noSaveReceipt")]), "noSaveReceipt"],
  ["turn unavailable", checked([], [unconfirmed("promptUnavailable")]), "unavailable"],
  ["file missing", checked([run, read(5), { kind: "savedFilePresence", fileExists: false }]), "fileMissing"],
  ["file unknown", checked([run, read(5), { kind: "savedFilePresence", fileExists: null }]), "fileUnknown"],
  ["saved nodes differ", checked([run, read(5), file(false)]), "fileDiffers"],
  ["saved nodes not compared", checked([run, read(5), file(null)]), "fileNotCompared"],
  ["nothing was run", checked([{ kind: "saved", path: "/a.lgp" }], [never("noExecutionReceipt")]), "notRun"],
  ["no table was looked at", checked([run], [never("noTableReadReceipt")]), "noTable"],
  ["nothing to report", checked([], [never("noExecutionReceipt")]), undefined],
] as const)("sums up the checks of a turn: %s", (_, input, verdict) => {
  expect(verificationVerdict(input, false)).toBe(verdict)
})

test("a stopped turn says nothing about success, and still names what did not match", () => {
  expect(verificationVerdict(checked([run, read(5)]), true)).toBeUndefined()
  expect(verificationVerdict(checked([run, read(0)], [unconfirmed("unreadTableRows")]), true)).toBeUndefined()
  expect(verificationVerdict(checked([run], [unconfirmed("noSaveReceipt")]), true)).toBe("noSaveReceipt")
})

test("knows a stopped or failed turn from its own answers and its end marker", () => {
  const history = (outcome: string) => [
    { type: "user", id: "one" },
    { type: "idle", id: "idle-one", outcome },
    { type: "user", id: "two" },
    { type: "idle", id: "idle-two", outcome: "succeeded" },
  ]

  expect(turnStopped([], history("succeeded"), "one")).toBe(false)
  expect(turnStopped([], history("interrupted"), "one")).toBe(true)
  expect(turnStopped([], history("failed"), "one")).toBe(true)
  expect(turnStopped([], history("interrupted"), "two")).toBe(false)
  expect(turnStopped([{ error: { type: "aborted" } }], [], "one")).toBe(true)
})

const copy = {
  t: (key: keyof typeof dict, params?: Record<string, string | number>) =>
    dict[key].replace(/{{(\w+)}}/g, (_, name: string) => String(params?.[name] ?? "")),
}

const big = (rowsRead: number, executionId?: string) => ({
  kind: "tableRead",
  port: 0,
  portGuid: "port",
  rowsRead,
  rowCount: 3669,
  ...(executionId ? { executionId } : {}),
})
const lines = (input: typeof Report.Type) => verificationList(copy, "ru", input).facts.map((line) => line.text)
const unchecked = (input: typeof Report.Type) => verificationList(copy, "ru", input).gaps.map((gap) => gap.label)

test("a preview of a completed run does not read as a partial calculation", () => {
  const input = checked([run, big(3, "run")], [unconfirmed("unreadTableRows")])

  expect(dict[`verified.summary.${verificationVerdict(input, false)!}`]).toBe("Проверено: расхождений нет")
  expect(lines(input)).toEqual(["Расчёт выполнен, шагов: 1", "Посчитано по всем строкам: 3\u00a0669"])
  expect(unchecked(input)).toEqual([])
  // Not one row looked at changes nothing: the line says what the calculation covered.
  expect(lines(checked([run, big(0, "run")]))[1]).toBe("Посчитано по всем строкам: 3\u00a0669")
})

test.each([
  ["without a launch", [big(3)], "Прочитаны строки таблицы · 3 из 3\u00a0669"],
  ["with another launch", [run, big(3, "other")], "Прочитаны строки результата · 3 из 3\u00a0669"],
])("keeps the plain words for a preview %s", (_, evidence, text) => {
  const input = checked(evidence, [unconfirmed("unreadTableRows")])

  expect(lines(input).at(-1)).toBe(text)
  expect(unchecked(input)).toEqual(["строки за пределами выборки"])
})

test("lists only real gaps, never what nobody asked for", () => {
  expect(unchecked(checked([run], [never("noSaveReceipt"), never("noTableReadReceipt")]))).toEqual([])
  expect(unchecked(checked([run], [never("noTableReadReceipt"), unconfirmed("noSaveReceipt")]))).toEqual([
    "сохранение пакета (нет подтверждения)",
  ])
})

test("counts the runs in one line and keeps every step behind it", () => {
  const again = (id: string) => ({ ...run, executionId: id })
  const list = verificationList(copy, "ru", checked([again("one"), again("two"), read(5)]))

  expect(list.facts.map((line) => [line.text, line.sources.length, line.count])).toEqual([
    ["Расчёт выполнен, шагов: 2", 2, undefined],
    ["Результат прочитан полностью: 5 строк", 1, undefined],
  ])
})

test("puts the calculation first, then what it covered, then what was read, then the rest", () => {
  const saved = { kind: "saved", path: "/a.lgp" }

  expect(lines(checked([saved, read(5), big(3, "run"), run]))).toEqual([
    "Расчёт выполнен, шагов: 1",
    "Посчитано по всем строкам: 3\u00a0669",
    "Результат прочитан полностью: 5 строк",
    "Сохранение пакета завершено",
  ])
})

test.each([
  [1, "1 строка"],
  [3, "3 строки"],
  [21, "21 строка"],
])("agrees the word with %s rows", (rowCount, words) => {
  expect(lines(checked([{ ...read(rowCount), rowCount }]))[0]).toBe(`Результат прочитан полностью: ${words}`)
})

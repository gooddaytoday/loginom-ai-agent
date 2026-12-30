import { expect, test } from "bun:test"
import { dict } from "./i18n/ru"
import { stepActivity } from "./step-activity"

function russianCopy() {
  const messages = new Map(Object.entries(dict))

  const t = (key: string, params?: Record<string, string | number | boolean>) =>
    (messages.get(key) ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(params?.[name] ?? ""))

  return { t }
}

const say = (tool: string, input: Record<string, unknown> = {}, running = true, metadata: Record<string, unknown> = {}) =>
  stepActivity(russianCopy(), { tool, input, metadata, running })

test.each([
  ["loginom_dock_node_apply", { target: { type: "transform.join_data" } }, "Соединяю таблицы"],
  [
    "loginom_dock_node_apply",
    { target: { type: "transform.join_data", label: "Продажи с клиентами" } },
    "Соединяю таблицы: «Продажи с клиентами»",
  ],
  [
    "loginom_dock_node_apply",
    { target: { type: "imports.text" }, parameters: { settings: { source: { source_path: "/user/sales.csv" } } } },
    "Загружаю данные из «sales.csv»",
  ],
  ["loginom_dock_node_apply", { target: { type: "unknown.kind" } }, "Настраиваю шаг сценария"],
  ["loginom_file_profile", { path: "C:\\data\\sales.xlsx" }, "Смотрю данные файла «sales.xlsx»"],
  ["loginom_package_find", { name: "Продажи" }, "Ищу пакет в Loginom"],
  ["loginom_dock_action_run", { action_key: "link.create" }, "Соединяю шаги сценария"],
  ["loginom_dock_action_run", { action_key: "package.save_as" }, "Сохраняю пакет"],
  ["loginom_dock_workspace_observe", {}, "Осматриваю сценарий"],
  ["loginom_something_new", {}, "Работаю со сценарием"],
])("says what %s is doing in plain words", (tool, input, phrase) => {
  expect(say(tool, input)?.text).toBe(phrase)
})

test("a finished call is told in the past", () => {
  expect(say("loginom_dock_node_apply", { target: { type: "transform.join_data" } }, false)?.text).toBe(
    "Соединил таблицы",
  )
})

test("a finished call with a confirmed receipt uses the receipt's words", () => {
  const loginom = {
    v: 1,
    operationId: "operation",
    state: "settled",
    status: "SUCCEEDED",
    kind: "configure",
    node: { guid: "node", label: "Соединение", type: "transform.join_data" },
  }

  expect(say("loginom_dock_node_apply", {}, false, { loginom })?.text).toBe("Настроил узел «Соединение»")
})

test("looking around is minor, so it never names a stretch of real work", () => {
  expect(say("loginom_dock_workspace_observe")?.minor).toBe(true)
  expect(say("loginom_dock_node_apply", { target: { type: "transform.join_data" } })?.minor).toBeUndefined()
})

test("tools outside Loginom are left to the timeline", () => {
  expect(say("shell")).toBeUndefined()
})

const quiet = (tool: string, metadata: Record<string, unknown> = {}, input: Record<string, unknown> = {}) =>
  say(tool, input, false, metadata)?.quiet === true

const receipt = (extra: Record<string, unknown>) => ({
  loginom: { v: 1, operationId: "operation", state: "settled", status: "SUCCEEDED", ...extra },
})

test("a finished call that says nothing is quiet", () => {
  expect(quiet("loginom_dock_workspace_observe")).toBe(true)
  expect(quiet("loginom_dock_node_apply", receipt({}))).toBe(true)
  expect(quiet("loginom_dock_node_wait", { loginomPending: true })).toBe(true)
  expect(quiet("loginom_dock_node_apply", { loginomPending: true }, { target: { type: "transform.join_data" } })).toBe(
    true,
  )
})

test("a finished call with something to tell or to show keeps its row", () => {
  expect(quiet("loginom_dock_node_apply", receipt({ kind: "configure", node: { guid: "n", label: "Итог", type: "transform.filter_data" } }))).toBe(false)
  expect(quiet("loginom_dock_node_apply", {}, { target: { type: "transform.join_data" } })).toBe(false)
  expect(quiet("loginom_dock_node_apply", { isError: true })).toBe(false)
  expect(quiet("loginom_dock_node_apply", receipt({ status: "FAILED" }))).toBe(false)
  expect(quiet("loginom_dock_workspace_observe", { loginomWindowRestarted: true })).toBe(false)
})

test("preparing Loginom says nothing once done, unless it failed", () => {
  expect(quiet("loginom_dock_prepare", receipt({}))).toBe(true)
  expect(quiet("loginom_dock_prepare", receipt({ status: "FAILED" }))).toBe(false)
})

test("delivering the person's file is sending it, not preparing a result", () => {
  expect(say("loginom_dock_artifact_deliver", { artifact_id: "a" })?.text).toBe("Передаю файл в Loginom")
  expect(say("loginom_dock_artifact_deliver", { path: "/data/me/sales.csv" })?.text).toBe("Передаю «sales.csv» в Loginom")
})

test("a name from the object prototype is an unknown call like any other", () => {
  const unknown = stepActivity(russianCopy(), { tool: "loginom_whatever", input: {}, metadata: {}, running: true })

  for (const tool of ["loginom_toString", "loginom___proto__"])
    expect(stepActivity(russianCopy(), { tool, input: {}, metadata: {}, running: true })).toEqual(unknown!)

  const configured = (type: string) =>
    stepActivity(russianCopy(), {
      tool: "loginom_dock_node_apply",
      input: { target: { type } },
      metadata: {},
      running: true,
    })

  expect(configured("constructor")).toEqual(configured("unknown.type")!)
})

test("the live line never prints an upload hash", () => {
  const name = `${"ab12".repeat(16)}-0-sales.csv`

  expect(say("loginom_file_profile", { path: "/user/" + name })?.text).toBe("Смотрю данные файла «sales.csv»")
  expect(say("loginom_dock_node_apply", { target: { type: "transform.join_data", label: "ab12ab12…" } })?.text).toBe(
    "Соединяю таблицы",
  )
})

test.each([
  ["C:\\Проекты\\Продажи\\Документы\\Текст для агента\\API магазина.docx.md", "Читаю документ «API магазина.docx»", "Прочитал документ «API магазина.docx»"],
  ["/data/Продажи/Документы/Правила.pdf", "Читаю документ «Правила.pdf»", "Прочитал документ «Правила.pdf»"],
])("names the project's document the agent reads: %s", (path, now, done) => {
  expect(say("read", { path })?.text).toBe(now)
  expect(say("read", { path }, false)?.text).toBe(done)
})

test.each(["/data/Продажи/итоги.csv", "/data/Документы/архив/итоги.csv", "/data/Продажи/Документы", undefined])(
  "leaves any other read to the usual words: %s",
  (path) => {
    expect(say("read", path ? { path } : {})).toBeUndefined()
  },
)

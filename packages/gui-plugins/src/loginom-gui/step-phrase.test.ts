import { expect, test } from "bun:test"
import { Option } from "effect"
import { decodeLoginomMetadata } from "../../../loginom-agent/src/loginom-metadata"
import { dict } from "./i18n/ru"
import { decodeFacts, failureReason, failureTitle, loginomStepPhrase, nativeFailure, rowsPhrase, tableRows, stepDetails, stepErrorCopy } from "./step-phrase"

function russianCopy() {
  const messages = new Map(Object.entries(dict))

  const t = (key: string, params?: Record<string, string | number | boolean>) =>
    (messages.get(key) ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(params?.[name] ?? ""))

  return { t }
}

const settled = {
  v: 1,
  operationId: "operation",
  state: "settled",
  status: "SUCCEEDED",
}

const saved = {
  ...settled,
  kind: "save",
  evidence: [
    { kind: "saved", path: "/user/ABC-анализ.lgp" },
    { kind: "reopenedGraphRead", nodeCount: 4, scope: "activeWorkflow" },
  ],
}

test.each([
  {
    facts: {
      kind: "execute",
      node: { guid: "node", label: "Импорт CSV", type: "imports.text" },
      ports: [{ guid: "output", index: 0, rowCount: 2400, columnCount: 6 }],
    },
    title: "Прочитал таблицу",
  },
  {
    facts: {
      kind: "add",
      node: { guid: "node", label: "Фильтр", type: "transform.filter_data" },
    },
    title: "Добавил узел «Фильтр»",
  },
  { facts: saved, title: "Сохранил «ABC-анализ.lgp»" },
  { facts: { kind: "build", nodeCount: 4 }, title: "Выполнил шаг в Loginom" },
])("formats $title from confirmed receipt fields", ({ facts, title }) => {
  expect(loginomStepPhrase(russianCopy(), decodeFacts({ ...settled, ...facts }))).toBe(title)
})

test("uses the same phrase inline and preserves the filename's case", () => {
  expect(loginomStepPhrase(russianCopy(), decodeFacts(saved), { lowercase: true })).toBe(
    "сохранил «ABC-анализ.lgp»",
  )
})

test("Save receipts use Save-specific titles for confirmed and ambiguous outcomes", () => {
  const confirmed = decodeFacts(decodeLoginomMetadata(saved))
  const ambiguous = decodeFacts(decodeLoginomMetadata({ ...settled, kind: "save", status: "AMBIGUOUS" }))
  expect(loginomStepPhrase(russianCopy(), confirmed)).toBe("Сохранил «ABC-анализ.lgp»")
  expect(failureTitle(russianCopy(), Option.getOrUndefined(ambiguous))).toBe(
    "Не удалось сохранить пакет в Loginom",
  )
})

test("falls back for an older receipt and distinguishes pending work", () => {
  expect(loginomStepPhrase(russianCopy(), decodeFacts(undefined))).toBe("Выполнил шаг в Loginom")
  expect(loginomStepPhrase(russianCopy(), decodeFacts({ ...settled, state: "running" }))).toBe(
    "Получил промежуточный результат Loginom",
  )
})

test("step details display the omitted manual edits even when every edit was omitted", () => {
  const details = (omitted: number) =>
    stepDetails(russianCopy(), Option.getOrUndefined(decodeFacts({ ...settled, manualEdits: { edits: [], omitted } })))

  expect(details(2)).toEqual(["Ручных правок не показано — 2"])
  expect(details(0)).toEqual([])
  expect(details(-1)).toEqual([])
})

test.each([
  {
    message: 'NODE_EXECUTION_FAILED — Loginom не ответил\n{"private":"raw"}',
    title: "Не удалось выполнить узел в Loginom · Loginom не ответил · попытка 1",
    copied: "Не удалось выполнить узел в Loginom · Loginom не ответил",
  },
  {
    message: "NODE_EXECUTION_FAILED",
    title: "Не удалось выполнить узел в Loginom · попытка 1",
    copied: "Не удалось выполнить узел в Loginom",
  },
  {
    message: "NODE_EXECUTION_FAILED — Столбец «FACT_NODE_EXECUTION_FAILED» не найден",
    title: "Не удалось выполнить узел в Loginom · Столбец «FACT_NODE_EXECUTION_FAILED» не найден · попытка 1",
    copied: "Не удалось выполнить узел в Loginom · Столбец «FACT_NODE_EXECUTION_FAILED» не найден",
  },
  {
    message: "NODE_EXECUTION_FAILED_COUNT не найден",
    title: "Не удалось выполнить узел в Loginom · NODE_EXECUTION_FAILED_COUNT не найден · попытка 1",
    copied: "Не удалось выполнить узел в Loginom · NODE_EXECUTION_FAILED_COUNT не найден",
  },
  {
    message: "The node timed out",
    title: "Не удалось выполнить узел в Loginom · попытка 1",
    copied: "Не удалось выполнить узел в Loginom · The node timed out",
  },
])("shows the step explanation and copies a localized error followed by the code", ({ message, title, copied }) => {
  const facts = Option.getOrUndefined(
    decodeFacts({
      ...settled,
      kind: "execute",
      status: "FAILED",
      ports: "invalid legacy value",
      attempt: 1,
      error: {
        code: "NODE_EXECUTION_FAILED",
        message,
        source: "loginom",
      },
    }),
  )

  expect(failureTitle(russianCopy(), facts)).toBe(title)
  expect(stepErrorCopy(russianCopy(), facts)).toBe(`${copied}\nNODE_EXECUTION_FAILED`)
  expect(failureReason(russianCopy(), undefined)).toBeUndefined()
})

test("names the scope of the graph and distinguishes it from reading the saved file", () => {
  const copy = russianCopy()

  expect(loginomStepPhrase(copy, { kind: "reopenedGraphRead", scope: "activeWorkflow", nodeCount: 4 })).toBe(
    "После повторного открытия прочитана схема активного сценария · узлов: 4",
  )
  expect(loginomStepPhrase(copy, { kind: "reopenedGraphRead", scope: "package", nodeCount: 4 })).toBe(
    "После повторного открытия прочитана схема пакета · узлов: 4",
  )
  expect(loginomStepPhrase(copy, {
    kind: "savedFileRead",
    scope: "package",
    nodeCount: 4,
    workflowGuidMatch: true,
    file: { mtime: "2026-11-29T12:00:00.000Z", size: 128, hash: "a".repeat(64) },
  })).toBe("Сохранённый файл пакета прочитан · узлов 4")
})

test.each([
  { fileExists: true, title: "Файл сохранённого пакета найден" },
  { fileExists: false, title: "Файл сохранённого пакета отсутствует по пути сохранения" },
  { fileExists: null, title: "Наличие файла сохранённого пакета не подтверждено" },
])("formats saved-file presence $fileExists", ({ fileExists, title }) => {
  expect(loginomStepPhrase(russianCopy(), { kind: "savedFilePresence", fileExists })).toBe(title)
})

test("native failures keep the explanation without its code and link only a verified node", () => {
  const node = { document_id: "sales", workflow_id: "main", node_id: "{fc94c88b-6b37-451b-9d57-a9378122d8a3}" }

  const error = {
    code: "NODE_EXECUTION_FAILED",
    message: "NODE_EXECUTION_FAILED — Ошибка чтения\nСтолбец «FACT_NODE_EXECUTION_FAILED» отсутствует",
    source: "loginom",
  }

  const failure = (details: { attribution: "verified_node" | "after_launch"; node?: typeof node }) =>
    nativeFailure(
      Option.getOrUndefined(
        decodeFacts(decodeLoginomMetadata({ ...settled, status: "FAILED", error: { ...error, ...details } })),
      ),
    )

  expect(failure({ attribution: "verified_node", node })).toEqual({
    kind: "node_failed",
    message: "Ошибка чтения\nСтолбец «FACT_NODE_EXECUTION_FAILED» отсутствует",
    node,
  })
  expect(failure({ attribution: "after_launch" })).toEqual({
    kind: "post_launch_message",
    message: "Ошибка чтения\nСтолбец «FACT_NODE_EXECUTION_FAILED» отсутствует",
  })
  expect(failure({ attribution: "after_launch", node })).toBeUndefined()
})

test.each([
  "No Execute was sent. Ask whether to execute the node",
  "Storage source exact destination differs for «Продажи»",
])("keeps an instruction to the model out of the line and in the details: %s", (message) => {
  const facts = Option.getOrUndefined(
    decodeFacts({ ...settled, kind: "execute", status: "FAILED", error: { code: "REFUSED", message, source: "runtime" } }),
  )

  expect(failureTitle(russianCopy(), facts)).toBe("Не удалось выполнить узел в Loginom")
  expect(stepDetails(russianCopy(), facts)).toContain(message)
})

test("writes a row count with the locale's digit groups", () => {
  const copy = { plural: (_: "output.rows", count: number) => `${count} строк` }

  expect(rowsPhrase(copy, "ru", 36690)).toBe(`36\u00a0690 строк`)
})

const hash = "c8de641f015f6a5449fb9e706ac62d8ad242a69731493e4880a1b2c3d4e5f607"
const configured = (label: string) =>
  decodeFacts({ ...settled, kind: "configure", node: { guid: "node", label, type: "imports.text" } })

test.each([
  { label: `${hash}-0-Продажи.csv`, title: "Настроил узел «Продажи.csv»" },
  { label: `${hash.slice(0, 56)}…`, title: "Настроил импорт" },
  { label: "c8de641f…", title: "Настроил импорт" },
])("never names a node by an upload hash: $title", ({ label, title }) => {
  expect(loginomStepPhrase(russianCopy(), configured(label))).toBe(title)
  expect(stepDetails(russianCopy(), Option.getOrUndefined(configured(label))).join()).not.toContain("c8de641f")
})

test("a step line counts the rows of its first output only", () => {
  expect(tableRows([{ index: 1, rowCount: 90 }, { index: 0, rowCount: 3579 }])).toBe(3579)
  expect(tableRows([{ port: 1, rowCount: 90 }, { port: 0, rowCount: 5 }])).toBe(5)
  expect(tableRows([])).toBeUndefined()
})

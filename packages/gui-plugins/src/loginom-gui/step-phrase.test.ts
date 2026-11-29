import { expect, test } from "bun:test"
import dict from "./i18n/step-ru"
import { decodeFacts, failureTitle, loginomStepPhrase } from "./step-phrase"
import { Option } from "effect"

function russianCopy() {
  const messages = new Map(Object.entries(dict))

  return {
    t: (key: string, params?: Record<string, string | number | boolean>) =>
      (messages.get(key) ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(params?.[name] ?? "")),
  }
}

const settled = { v: 1, operationId: "operation", state: "settled", status: "SUCCEEDED" }

test.each([
  { facts: { kind: "save" }, title: "Сохранил пакет в Loginom" },
  {
    facts: { kind: "add", node: { guid: "node", type: "transform.calculator", label: "Расчёт" } },
    title: "Добавил узел «Расчёт»",
  },
  { facts: { kind: "unrecognized" }, title: "Выполнил шаг в Loginom" },
])("formats $title from the receipt", ({ facts, title }) => {
  expect(loginomStepPhrase(russianCopy(), decodeFacts({ ...settled, ...facts }))).toBe(title)
})

test("uses the reported node label for an import whose result has a table", () => {
  const facts = decodeFacts({
    ...settled,
    kind: "execute",
    node: { guid: "node", type: "imports.text", label: "CSV Sales" },
    ports: [{ guid: "output", index: 0, rowCount: 2400, columnCount: 6 }],
  })

  expect(loginomStepPhrase(russianCopy(), facts, { lowercase: true })).toBe("прочитал таблицу «CSV Sales»")
})

test("falls back for an older receipt and distinguishes pending work", () => {
  expect(loginomStepPhrase(russianCopy(), decodeFacts(undefined))).toBe("Выполнил шаг в Loginom")
  expect(loginomStepPhrase(russianCopy(), decodeFacts({ v: 1, operationId: "operation", state: "running" }))).toBe(
    "Получил промежуточный результат Loginom",
  )
})

test("uses the failure message and attempt from the v1 receipt", () => {
  const facts = decodeFacts({
    ...settled,
    status: "FAILED",
    kind: "execute",
    attempt: 1,
    error: { code: "NODE_EXECUTION_FAILED", message: "Выполнение остановлено", source: "loginom" },
  })

  expect(failureTitle(russianCopy(), Option.getOrUndefined(facts))).toBe(
    "Не удалось выполнить узел в Loginom · Выполнение остановлено · попытка 1",
  )
})

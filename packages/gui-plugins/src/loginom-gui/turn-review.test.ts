import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { dict } from "./i18n/ru"
import { turnReview } from "./turn-review"

const copy = {
  t: (key: keyof typeof dict, params: Record<string, string | number> = {}) =>
    String(dict[key]).replace(/{{(\w+)}}/g, (_, name) => String(params[name])),
  toolTitle: () => "Чтение",
}

const read = (id: string, path: string, status = "completed") => ({
  type: "tool",
  id,
  name: "read",
  state: { status, input: { path }, content: [], metadata: {} },
})

const turn = (...content: unknown[]) =>
  // SAFETY: the review reads only these fields of a message.
  [
    { type: "user", id: "msg_1", text: "Собери загрузку", time: { created: 0 } },
    { type: "assistant", id: "msg_2", content, metadata: { instructionSources: ["core/instructions"] } },
  ] as unknown as SessionMessageInfo[]

test("a project's chat names its instructions and every document the agent opened once", () => {
  const messages = turn(
    read("1", "/data/Продажи/Документы/Текст для агента/API магазина.docx.md"),
    read("2", "/data/Продажи/Документы/Текст для агента/API магазина.docx.md"),
    read("3", "/data/Продажи/Документы/Правила.pdf"),
    read("4", "/data/Продажи/Документы/Не открылся.pdf", "error"),
    read("5", "/data/Продажи/итоги.csv"),
  )

  expect(turnReview(copy, messages, { project: true }).instructions).toEqual([
    "Инструкции проекта",
    "Документ «API магазина.docx»",
    "Документ «Правила.pdf»",
  ])
})

test("a chat without a project does not speak of a project", () => {
  expect(turnReview(copy, turn()).instructions).toEqual(["Инструкции из файлов"])
})

test("a dashboard is among the files the turn created, once however often it was changed", () => {
  const page = (id: string, createdFiles: string[]) => ({
    type: "tool", id, name: "dashboard_page", state: { status: "completed", input: {}, content: [], metadata: { createdFiles } },
  })
  const { created } = turnReview(copy, turn(page("1", ["dashboard.html"]), page("2", [])))
  expect(created).toHaveLength(1)
  expect(JSON.stringify(created)).toContain("dashboard.html")
})

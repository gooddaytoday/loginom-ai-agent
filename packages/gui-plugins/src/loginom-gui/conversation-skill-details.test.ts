import { expect, test } from "bun:test"
import { removeSkillDetail, sensitiveDetails } from "./conversation-skill-details"

function findDetail(draft: Parameters<typeof sensitiveDetails>[0], text: string) {
  const detail = sensitiveDetails(draft).find((item) => item.field === "instructions" && item.text === text)

  if (!detail) throw new Error(`Missing detail: ${text}`)

  return detail
}

test("removes the selected detail and preserves other instructions and detected details", () => {
  const draft = {
    name: "Проверка данных",
    description: "Используй при проверке фильтра",
    instructions: "Проверь результат в «Продажи за месяц.lgp» и сравни числа.\n" +
      "Пример: в «Продажи за месяц.lgp».\n" +
      "Контакт: analyst@example.test, Иванова А. В.\n" +
      "Путь: «C:\\Учебные данные\\Вход.csv».\n" +
      "пароль: условный",
  }

  const details = sensitiveDetails(draft)

  expect(details.map((item) => item.text)).toEqual(expect.arrayContaining([
    "Продажи за месяц.lgp", "analyst@example.test", "Иванова А. В.", "C:\\Учебные данные\\Вход.csv", "пароль: условный",
  ]))

  const examples = details.filter((item) => item.text === "Продажи за месяц.lgp")
  expect(examples).toHaveLength(2)
  const example = examples.find((item) => item.start > draft.instructions.indexOf("Пример:"))

  if (!example) throw new Error("Missing file in the example")

  const withoutExample = removeSkillDetail(draft, example)
  expect(withoutExample.instructions).toBe(draft.instructions.replace("Пример: в «Продажи за месяц.lgp».", "Пример."))
  const clean = removeSkillDetail(withoutExample, findDetail(withoutExample, "Продажи за месяц.lgp"))

  expect(clean).toEqual({
    ...draft,
    instructions: "Проверь результат и сравни числа.\n" +
      "Пример.\n" +
      "Контакт: analyst@example.test, Иванова А. В.\n" +
      "Путь: «C:\\Учебные данные\\Вход.csv».\n" +
      "пароль: условный",
  })
  expect(sensitiveDetails(clean).map((item) => item.text)).not.toContain("Продажи за месяц.lgp")
})

test("keeps email addresses in other fields and addresses that contain the selected text", () => {
  const draft = {
    name: "Проверка рассылки",
    description: "Отчёт для ann@example.test",
    instructions: "Отправь отчёт на ann@example.test и копию на joann@example.test.  Сохрани итог.",
  }

  const clean = removeSkillDetail(draft, findDetail(draft, "ann@example.test"))

  expect(clean).toEqual({ ...draft, instructions: "Отправь отчёт и копию на joann@example.test.  Сохрани итог." })
  expect(sensitiveDetails(clean).map((item) => item.text)).toEqual(["ann@example.test", "joann@example.test"])
})

test("keeps the neighboring UNC path and CRLF when removing a quoted drive path", () => {
  const drive = "C:\\Work folder\\sales.csv"
  const unc = "\\\\host\\share\\backup.xlsx"

  const draft = {
    name: "Проверка файлов",
    description: "Проверь резервную копию",
    instructions: `Проверь «${drive}», затем «${unc}».\r\nСравни колонки.`,
  }

  const clean = removeSkillDetail(draft, findDetail(draft, drive))

  expect(clean.instructions).toBe(`Проверь, затем «${unc}».\r\nСравни колонки.`)
  expect(sensitiveDetails(clean).map((item) => item.text)).toEqual([unc])
})

test("keeps the instruction ending in a colon and the next line", () => {
  const draft = {
    name: "Проверка суммы",
    description: "Используй при проверке отчёта",
    instructions: "Проверь итоговую сумму и отправь отчёт на ann@example.test:\nСверь число строк.",
  }

  const clean = removeSkillDetail(draft, findDetail(draft, "ann@example.test"))

  expect(clean.instructions).toBe("Проверь итоговую сумму и отправь отчёт:\nСверь число строк.")
})

test.each([
  [String.raw`C:\Program Files\Work\report.csv`, false],
  [String.raw`\\host\shared folder\Work\monthly report.csv`, true],
  [String.raw`C:\Program Files\Work`, false],
  [String.raw`C:\Program Files (x86)\Work\monthly report (backup).csv`, true],
  [String.raw`C:\Program Files`, false],
  [String.raw`C:\Program Files (x86)\Work\report.csv`, false],
])("removes %s as a single Windows path", (path, quoted) => {
  const draft = {
    name: "Проверка отчёта",
    description: "Используй при проверке файлов",
    instructions: `Проверь отчёт в ${quoted ? `«${path}»` : path}, затем сравни колонки.`,
  }

  expect(sensitiveDetails(draft).map((item) => item.text)).toEqual([path])
  const clean = removeSkillDetail(draft, findDetail(draft, path))

  expect(clean.instructions).toBe("Проверь отчёт, затем сравни колонки.")
})

test.each([false, true])("keeps the following instruction and filename when deleting a path (quoted: %s)", (quoted) => {
  const path = String.raw`C:\Work\archive`
  const filename = "backup.csv"
  const wrap = (value: string) => quoted ? `\`${value}\`` : value

  const draft = {
    name: "Проверка архива",
    description: "Используй при проверке файлов",
    instructions: `Открой ${wrap(path)} и сравни с ${wrap(filename)}.`,
  }

  expect(sensitiveDetails(draft).map((item) => item.text)).toEqual([path, filename])

  const clean = removeSkillDetail(draft, findDetail(draft, path))

  expect(clean.instructions).toBe(`Открой и сравни с ${wrap(filename)}.`)
  expect(sensitiveDetails(clean).map((item) => item.text)).toEqual([filename])
})

test.each([
  String.raw`C:\Program Files\Work\monthly report.csv`,
  String.raw`C:\Program Files\Work\report then.csv`,
  String.raw`\\host\shared folder\Work\monthly report.csv`,
  String.raw`C:\Program Files (x86)\Work\monthly report (backup).csv`,
])("offers no removable fragment of an ambiguous unquoted path %s", (path) => {
  const draft = {
    name: "Проверка отчёта",
    description: "Используй при проверке файлов",
    instructions: `Проверь ${path}, затем сравни колонки.`,
  }

  expect(sensitiveDetails(draft)).toEqual([])
})

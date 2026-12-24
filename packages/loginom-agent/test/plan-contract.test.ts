import { expect, test } from "bun:test"
import { readPlan } from "../src/plan-contract"

const plan = `Файл прочитан.

## План: продажи по магазинам

### На входе
- Продажи.csv, 1 240 строк. Даты записаны текстом.

### Шаги сценария
1. Загрузить файл и исправить тип даты.
   Узел «Импорт текстового файла».
2. Убрать возвраты: строки с отрицательной суммой.

### Нужно решить
- Считать ли магазин «Склад»? Предлагаю не считать.`

test("a plan keeps its title, its sections as they came and its steps in order", () => {
  expect(readPlan(plan)).toEqual({
    title: "продажи по магазинам",
    before: "Файл прочитан.",
    intro: "",
    sections: [
      { title: "На входе", text: "- Продажи.csv, 1 240 строк. Даты записаны текстом." },
      {
        title: "Шаги сценария",
        text: "1. Загрузить файл и исправить тип даты.\n   Узел «Импорт текстового файла».\n2. Убрать возвраты: строки с отрицательной суммой.",
      },
      { title: "Нужно решить", text: "- Считать ли магазин «Склад»? Предлагаю не считать." },
    ],
    steps: ["Загрузить файл и исправить тип даты.", "Убрать возвраты: строки с отрицательной суммой."],
  })
  expect(readPlan("# Plan: weekly report\r\n\r\n## Pages\r\n1) Totals\r\n")).toMatchObject({
    title: "weekly report",
    sections: [{ title: "Pages", text: "1) Totals" }],
    steps: ["Totals"],
  })
})

test.each([
  ["an intermediate answer", "Читаю файл, затем предложу план."],
  ["an answer with a list", "## Что в файле\n1. Даты\n2. Суммы"],
  ["a plan without steps", "## План: продажи\n### На входе\n- Продажи.csv"],
  ["a plan without a title", "## План\n### Шаги\n1. Импорт"],
  ["an example in a code block", "```\n## План: продажи\n### Шаги\n1. Импорт\n```"],
  ["nothing", ""],
])("%s stays a text", (_, answer) => {
  expect(readPlan(answer)).toBeUndefined()
})

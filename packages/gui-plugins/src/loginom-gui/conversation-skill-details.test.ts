import { expect, test } from "bun:test"
import { removeSkillDetail, sensitiveDetails } from "./conversation-skill-details"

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

  expect(sensitiveDetails(draft)).toEqual(expect.arrayContaining([
    "Продажи за месяц.lgp", "analyst@example.test", "Иванова А. В.", "C:\\Учебные данные\\Вход.csv", "пароль: условный",
  ]))

  const clean = removeSkillDetail(draft, "Продажи за месяц.lgp")

  expect(clean).toEqual({
    ...draft,
    instructions: "Проверь результат и сравни числа.\n" +
      "Контакт: analyst@example.test, Иванова А. В.\n" +
      "Путь: «C:\\Учебные данные\\Вход.csv».\n" +
      "пароль: условный",
  })
  expect(sensitiveDetails(clean)).not.toContain("Продажи за месяц.lgp")
})

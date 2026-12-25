import { expect, test } from "bun:test"
import en from "./i18n/en"
import ru from "./i18n/ru"

// Without the product named, the agent may count in a shell script and ask to run code instead of working in Loginom.
test("every task the start screen sends is a task for Loginom", () => {
  for (const messages of [en, ru]) {
    const prompts = Object.entries(messages).filter(([key]) => /^start\w+Prompt$/.test(key))

    expect(prompts).toHaveLength(5)
    for (const [, text] of prompts) expect(text).toContain("Loginom")
  }
})

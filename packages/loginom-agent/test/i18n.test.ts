import { expect, test } from "bun:test"
import * as English from "../src/en"
import * as Russian from "../src/ru"

const placeholders = (message: string) => [...message.matchAll(/{{\s*([^}]+?)\s*}}/g)].map(([, name]) => name).sort()

test.each([
  { name: "package RPC", english: English.packageList, russian: Russian.packageList },
  { name: "repeat question", english: English.repeatQuestion, russian: Russian.repeatQuestion },
  { name: "activity", english: English.activity, russian: Russian.activity },
  { name: "window panel", english: English.windowPanel, russian: Russian.windowPanel },
])("localizes every $name string in Russian and preserves its placeholders", ({ english, russian }) => {
  const translations: Partial<Record<string, string>> = russian
  expect(Object.keys(russian).sort()).toEqual(Object.keys(english).sort())
  for (const [key, source] of Object.entries(english)) {
    const translation = translations[key]
    expect(translation, key).not.toBe(source)
    expect(placeholders(translation ?? ""), key).toEqual(placeholders(source))
  }
})

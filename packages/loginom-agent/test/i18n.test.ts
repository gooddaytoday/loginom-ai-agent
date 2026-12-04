import { expect, test } from "bun:test"
import { packageList as packageListEnglish, repeatQuestion as repeatEnglish } from "../src/en"
import { packageList as packageListRussian, repeatQuestion as repeatRussian } from "../src/ru"

const placeholders = (message: string) => [...message.matchAll(/{{\s*([^}]+?)\s*}}/g)].map(([, name]) => name).sort()

test.each([
  { name: "package RPC", english: packageListEnglish, russian: packageListRussian },
  { name: "repeat question", english: repeatEnglish, russian: repeatRussian },
])("localizes every $name string in Russian and preserves its placeholders", ({ english, russian }) => {
  const translations: Partial<Record<string, string>> = russian
  expect(Object.keys(russian).sort()).toEqual(Object.keys(english).sort())
  for (const [key, source] of Object.entries(english)) {
    const translation = translations[key]
    expect(translation, key).not.toBe(source)
    expect(placeholders(translation ?? ""), key).toEqual(placeholders(source))
  }
})

import { expect, test } from "bun:test"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) =>
  Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

test.each([
  { scope: "plugin", english: englishPlugin, russian: russianPlugin },
  { scope: "shared", english: englishShared, russian: russianShared },
])("Russian $scope strings cover English keys and preserve placeholders", ({ english, russian }) => {
  const translations: Partial<Record<string, string>> = russian

  expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key))).toEqual([])

  for (const [key, source] of Object.entries(english)) {
    expect(placeholders(translations[key] ?? ""), key).toEqual(placeholders(source))
  }
})

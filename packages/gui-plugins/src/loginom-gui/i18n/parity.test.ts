import { expect, test } from "bun:test"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) =>
  Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

// Hub copy uses the English fallback until its separate language review.
const hubFallback = (key: string) =>
  key.startsWith("catalog.hub.") ||
  key.startsWith("catalog.favorite.") ||
  key === "catalog.description" ||
  key === "catalog.tab.updates" ||
  key === "catalog.tab.history"

test.each([
  { scope: "plugin", english: englishPlugin, russian: russianPlugin, fallback: hubFallback },
  { scope: "shared", english: englishShared, russian: russianShared, fallback: () => false },
])("Russian $scope strings preserve coverage and placeholders", ({ english, russian, fallback }) => {
  const translations: Partial<Record<string, string>> = russian

  expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key) && !fallback(key))).toEqual([])

  for (const [key, source] of Object.entries(english)) {
    const translation = translations[key]

    if (translation === undefined && fallback(key)) continue

    expect(placeholders(translation ?? ""), key).toEqual(placeholders(source))
  }
})

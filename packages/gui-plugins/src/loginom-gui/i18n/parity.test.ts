import { expect, test } from "bun:test"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) =>
  Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

// Hub scenario copy awaiting separate Russian language review.
const scenarioFallbacks = [
  "catalog.scenario.checking",
  "catalog.scenario.compatible",
  "catalog.scenario.incompatible",
  "catalog.scenario.versionUnknown",
  "catalog.scenario.confirm",
  "catalog.scenario.previewFailed",
  "catalog.scenario.connectionChanged",
  "catalog.scenario.withdrawn",
  "catalog.scenario.nameTaken",
  "catalog.scenario.checkFailed",
  "catalog.scenario.occupied",
  "catalog.scenario.absent",
] satisfies (keyof typeof englishPlugin)[]

test.each([
  { scope: "plugin", english: englishPlugin, russian: russianPlugin, fallbacks: scenarioFallbacks },
  { scope: "shared", english: englishShared, russian: russianShared, fallbacks: [] },
])("Russian $scope strings cover English keys and preserve placeholders", ({ english, russian, fallbacks }) => {
  const translations: Partial<Record<string, string>> = russian

  expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key)).sort()).toEqual([...fallbacks].sort())

  for (const [key, source] of Object.entries(english)) {
    expect(placeholders(translations[key] ?? source), key).toEqual(placeholders(source))
  }
})

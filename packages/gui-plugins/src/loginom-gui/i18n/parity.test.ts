import { expect, test } from "bun:test"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) =>
  Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

// Hub lifecycle and scenario copy awaiting separate Russian language review.
const hubFallbacks = [
  "catalog.hub.cancel",
  "catalog.hub.change.added",
  "catalog.hub.change.before",
  "catalog.hub.change.changed",
  "catalog.hub.change.internet",
  "catalog.hub.change.loginom",
  "catalog.hub.change.no",
  "catalog.hub.change.noFiles",
  "catalog.hub.change.removed",
  "catalog.hub.change.tier",
  "catalog.hub.change.yes",
  "catalog.hub.changes",
  "catalog.hub.history.install",
  "catalog.hub.history.remove",
  "catalog.hub.history.revert",
  "catalog.hub.history.update",
  "catalog.hub.historyReading",
  "catalog.hub.historyUnavailable",
  "catalog.hub.noHistory",
  "catalog.hub.noUpdates",
  "catalog.hub.operationFailed",
  "catalog.hub.remove",
  "catalog.hub.removeDescription",
  "catalog.hub.removeTitle",
  "catalog.hub.revert",
  "catalog.hub.revertDescription",
  "catalog.hub.revertLink",
  "catalog.hub.revertTitle",
  "catalog.hub.update",
  "catalog.hub.updateConsent",
  "catalog.hub.updateTo",
  "catalog.hub.updated",
  "catalog.tab.history",
  "catalog.tab.updates",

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
  { scope: "plugin", english: englishPlugin, russian: russianPlugin, fallbacks: hubFallbacks },
  { scope: "shared", english: englishShared, russian: russianShared, fallbacks: [] },
])("Russian $scope strings cover English keys and preserve placeholders", ({ english, russian, fallbacks }) => {
  const translations: Partial<Record<string, string>> = russian

  expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key)).sort()).toEqual([...fallbacks].sort())

  for (const [key, source] of Object.entries(english)) {
    expect(placeholders(translations[key] ?? source), key).toEqual(placeholders(source))
  }
})

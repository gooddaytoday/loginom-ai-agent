import { expect, test } from "bun:test"
import englishUpdater from "../../updater/i18n/en"
import russianUpdater from "../../updater/i18n/ru"
import englishWsl from "../../wsl/i18n/en"
import russianWsl from "../../wsl/i18n/ru"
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
  { scope: "updater", english: englishUpdater, russian: russianUpdater, fallbacks: [] },
  { scope: "WSL", english: englishWsl, russian: russianWsl, fallbacks: [] },
])("Russian $scope strings cover English keys and preserve placeholders", ({ english, russian, fallbacks }) => {
  const translations: Partial<Record<string, string>> = russian

  expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key)).sort()).toEqual([...fallbacks].sort())

  for (const [key, source] of Object.entries(english)) {
    expect(placeholders(translations[key] ?? source), key).toEqual(placeholders(source))
  }
})

test("Russian catalog labels name the planned actions as in the prototype", () => {
  expect(russianPlugin["catalog.item.regression-studio.title"]).toBe("Проверить на эталоне")
  expect(russianPlugin["catalog.item.scenario-tournament.title"]).toBe("Сравнить версии")
  expect(russianPlugin["catalog.item.migration-bridge.title"]).toBe("Собрать пакет из SQL")
  expect(russianPlugin["catalog.soon"]).toBe("Скоро")
})

test("Russian package actions and the public stand use the agreed labels", () => {
  expect(russianPlugin.composerCheck).toBe("Проверить")
  expect(russianPlugin["catalog.item.package-linter.title"]).toBe(russianPlugin.composerCheck)
  expect(russianPlugin["check.title"]).toBe(russianPlugin.composerCheck)
  expect(russianPlugin.composerImprove).toBe("Улучшить")
  expect(russianPlugin["catalog.item.package-improve.title"]).toBe(russianPlugin.composerImprove)
  expect(russianPlugin["packageView.open"]).toBe("Посмотреть в Loginom")
  expect(russianPlugin["changes.loginom"]).toBe(russianPlugin["packageView.open"])
  expect(russianPlugin.publicStandDescription).toContain("app.loginom.ai — публичный стенд Loginom")
})

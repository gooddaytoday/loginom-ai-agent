import { expect, test } from "bun:test"
import englishUpdater from "../../updater/i18n/en"
import russianUpdater from "../../updater/i18n/ru"
import englishWsl from "../../wsl/i18n/en"
import russianWsl from "../../wsl/i18n/ru"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) =>
  Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

test.each([
  { scope: "plugin", english: englishPlugin, russian: russianPlugin },
  { scope: "shared", english: englishShared, russian: russianShared },
  { scope: "updater", english: englishUpdater, russian: russianUpdater },
  { scope: "WSL", english: englishWsl, russian: russianWsl },
])("Russian $scope strings cover English keys and preserve placeholders", ({ english, russian }) => {
  const translations: Partial<Record<string, string>> = russian

  expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key))).toEqual([])

  for (const [key, source] of Object.entries(english)) {
    expect(placeholders(translations[key] ?? ""), key).toEqual(placeholders(source))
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

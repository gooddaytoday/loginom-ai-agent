import { describe, expect, test } from "bun:test"
import { dict as uiEnglish } from "@opencode/ui/i18n/en"
import { dict as uiRussian } from "@opencode/ui/i18n/ru"
import { DESKTOP_NATIVE_LOCALES } from "./desktop-native"
import { dict as appEnglish } from "./en"
import { dict as appRussian } from "./ru"
import { loadInitialLocale, localizedListParts, richTemplateParts } from "./language"

describe("rich translations", () => {
  test("lets the translated phrase position a rich slot", () => {
    const names = { type: "names" }
    expect(richTemplateParts("Written by {{names}}", { names })).toEqual(["Written by ", names])
    expect(richTemplateParts("{{names}} tarafından yazıldı", { names })).toEqual([names, " tarafından yazıldı"])
  })

  test("keeps list elements intact while localizing punctuation", () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }]
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the check is that no element was stringified
    expect(localizedListParts("en", items).filter((part) => typeof part !== "string")).toEqual(items)
  })
})

const appExceptions = [
  // Product, provider and platform names.
  "voice.assistant",
  "desktop.menu.app",
  "provider.connect.opencode.name",
  "provider.connect.opencode.freeName",
  "model.provider.anthropic",
  "model.provider.openai",
  "model.provider.google",
  "model.provider.xai",
  "model.provider.meta",
  "session.header.open.finder",
  "settings.about.copyright",
  "usage.section.go",
  "usage.section.console",
  // Formats, keyboard legends, tool names and example addresses.
  "model.details.input.pdf",
  "dialog.server.add.placeholder",
  "dialog.server.add.namePlaceholder",
  "server.connect.link.placeholder",
  "settings.about.website",
  "settings.permissions.tool.bash.title",
  "settings.permissions.tool.lsp.title",
  "common.key.esc",
  "common.key.ctrl",
  "common.key.alt",
  "common.key.shift",
  "common.key.meta",
  "common.key.backspace",
  "common.key.enter",
  "common.key.tab",
  "common.key.delete",
  "common.key.home",
  "common.key.end",
  "common.key.pageUp",
  "common.key.pageDown",
  "common.key.insert",
  // Formatting templates without prose.
  "palette.session.location",
  "common.loading.ellipsis",
  "prompt.toast.uploading.percent",
  "dialog.directory.recentProject",
  "session.todo.moreInProgress",
  "session.activity.summary",
  "settings.search.result",
  "settings.search.page",
  "settings.search.result.unscoped",
  "settings.search.empty.query",
  "settings.timeline.summary",
  // Names of the selectable audio clips.
  "sound.option.alert01",
  "sound.option.alert02",
  "sound.option.alert03",
  "sound.option.alert04",
  "sound.option.alert05",
  "sound.option.alert06",
  "sound.option.alert07",
  "sound.option.alert08",
  "sound.option.alert09",
  "sound.option.alert10",
  "sound.option.bipbop01",
  "sound.option.bipbop02",
  "sound.option.bipbop03",
  "sound.option.bipbop04",
  "sound.option.bipbop05",
  "sound.option.bipbop06",
  "sound.option.bipbop07",
  "sound.option.bipbop08",
  "sound.option.bipbop09",
  "sound.option.bipbop10",
  "sound.option.staplebops01",
  "sound.option.staplebops02",
  "sound.option.staplebops03",
  "sound.option.staplebops04",
  "sound.option.staplebops05",
  "sound.option.staplebops06",
  "sound.option.staplebops07",
  "sound.option.nope01",
  "sound.option.nope02",
  "sound.option.nope03",
  "sound.option.nope04",
  "sound.option.nope05",
  "sound.option.nope06",
  "sound.option.nope07",
  "sound.option.nope08",
  "sound.option.nope09",
  "sound.option.nope10",
  "sound.option.nope11",
  "sound.option.nope12",
  "sound.option.yup01",
  "sound.option.yup02",
  "sound.option.yup03",
  "sound.option.yup04",
  "sound.option.yup05",
  "sound.option.yup06",
] satisfies (keyof typeof appEnglish)[]

const uiExceptions = [
  // Formatting fragments and an example callback address.
  "ui.lineComment.label.suffix",
  "ui.lineComment.editorLabel.suffix",
  "ui.list.emptyWithFilter.suffix",
  "ui.promptInput.uploading",
  "ui.redirectPaste.placeholder",
  "ui.message.modelVariant",
] satisfies (keyof typeof uiEnglish)[]

const placeholders = (message: string) => [...message.matchAll(/{{\s*([^}]+?)\s*}}/g)].map(([, name]) => name).sort()

describe("dictionaries", () => {
  test("starts in Russian with no saved language", async () => {
    expect(await loadInitialLocale()).toBe("ru")
  })

  test.each([
    { name: "app", english: appEnglish, russian: appRussian },
    { name: "UI", english: uiEnglish, russian: uiRussian },
  ])("covers every English key in the Russian $name dictionary", ({ english, russian }) => {
    expect(Object.keys(english).filter((key) => !Object.hasOwn(russian, key))).toEqual([])
  })

  test.each([
    { name: "app and Desktop", english: appEnglish, russian: appRussian, exceptions: appExceptions },
    { name: "UI", english: uiEnglish, russian: uiRussian, exceptions: uiExceptions },
  ])("localizes Russian $name strings and preserves placeholders", ({ english, russian, exceptions }) => {
    const translations: Partial<Record<string, string>> = russian
    expect(
      Object.entries(english)
        .filter(([key, source]) => translations[key] === source)
        .map(([key]) => key)
        .sort(),
    ).toEqual([...exceptions].sort())
    for (const [key, source] of Object.entries(english)) {
      expect(placeholders(translations[key] ?? ""), key).toEqual(placeholders(source))
    }
  })

  test("are flat string maps in every locale", async () => {
    const modules = await Promise.all(
      DESKTOP_NATIVE_LOCALES.flatMap((locale) => [
        import(`./${locale}`),
        import(`../../../../ui/src/i18n/${locale}`),
      ]),
    )

    const nested = modules.flatMap((module) =>
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the check is that no value is nested
      Object.entries<unknown>(module.dict).filter(([, value]) => typeof value !== "string"),
    )

    expect(nested).toEqual([])
  })
})

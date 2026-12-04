import { expect, test } from "bun:test"
import { dict as appEnglish } from "../../../../app/src/runtime/i18n/en"
import { dict as appRussian } from "../../../../app/src/runtime/i18n/ru"
import browserEnglish from "../../browser/i18n/en"
import browserRussian from "../../browser/i18n/ru"
import btwEnglish from "../../btw/i18n/en"
import btwRussian from "../../btw/i18n/ru"
import contextEnglish from "../../context/i18n/en"
import contextRussian from "../../context/i18n/ru"
import debugEnglish from "../../debug/i18n/en"
import debugRussian from "../../debug/i18n/ru"
import detailsEnglish from "../../details/i18n/en"
import detailsRussian from "../../details/i18n/ru"
import fileEnglish from "../../file/i18n/en"
import fileRussian from "../../file/i18n/ru"
import reviewEnglish from "../../review/i18n/en"
import reviewRussian from "../../review/i18n/ru"
import sshEnglish from "../../ssh/i18n/en"
import sshRussian from "../../ssh/i18n/ru"
import terminalEnglish from "../../terminal/i18n/en"
import terminalRussian from "../../terminal/i18n/ru"
import updaterEnglish from "../../updater/i18n/en"
import updaterRussian from "../../updater/i18n/ru"
import wslEnglish from "../../wsl/i18n/en"
import wslRussian from "../../wsl/i18n/ru"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) => Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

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

  expect(
    Object.keys(english)
      .filter((key) => !Object.hasOwn(russian, key))
      .sort(),
  ).toEqual([...fallbacks].sort())

  for (const [key, source] of Object.entries(english)) {
    expect(placeholders(translations[key] ?? source), key).toEqual(placeholders(source))
  }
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

// Shared formatting templates are also included in the plugin dictionary.
const sharedExceptions = [
  "failure.codeAndMessage",
  "failure.withReason",
  "failure.withAttempt",
  "failure.withReasonAndAttempt",
  "output.count",
]

const pluginExceptions = [
  ...sharedExceptions,
  "facts.from",
  "facts.to",
  "loginom",
  "component.javascript",
  "component.python",
  "diagnostics.loginom",
  "diagnostics.go.loginom",
  "graph.detail.endpoints",
  "windows.menu",
  "title",
  "docs.pdf",
  "docs.docx",
  "docs.md",
  "catalog.tier.loginom",
  "permissionTitle",
]

const fileExceptions = [
  "open.app.vscode",
  "open.app.cursor",
  "open.app.zed",
  "open.app.textmate",
  "open.app.antigravity",
  "open.app.iterm2",
  "open.app.ghostty",
  "open.app.warp",
  "open.app.xcode",
  "open.app.androidStudio",
  "open.app.powershell",
  "open.app.sublimeText",
  "open.finder",
]

test.each([
  { scope: "app and Desktop", english: appEnglish, russian: appRussian, exceptions: appExceptions },
  { scope: "Loginom plugin", english: englishPlugin, russian: russianPlugin, exceptions: pluginExceptions },
  { scope: "Loginom shared", english: englishShared, russian: russianShared, exceptions: sharedExceptions },
  { scope: "browser", english: browserEnglish, russian: browserRussian, exceptions: [] },
  { scope: "btw", english: btwEnglish, russian: btwRussian, exceptions: [] },
  { scope: "context", english: contextEnglish, russian: contextRussian, exceptions: [] },
  { scope: "debug", english: debugEnglish, russian: debugRussian, exceptions: ["direction.ltr", "direction.rtl"] },
  { scope: "details", english: detailsEnglish, russian: detailsRussian, exceptions: ["mcp"] },
  { scope: "file", english: fileEnglish, russian: fileRussian, exceptions: fileExceptions },
  { scope: "review", english: reviewEnglish, russian: reviewRussian, exceptions: [] },
  {
    scope: "ssh",
    english: sshEnglish,
    russian: sshRussian,
    exceptions: ["label", "placeholder", "form.namePlaceholder"],
  },
  { scope: "terminal", english: terminalEnglish, russian: terminalRussian, exceptions: [] },
  { scope: "updater", english: updaterEnglish, russian: updaterRussian, exceptions: [] },
  { scope: "wsl", english: wslEnglish, russian: wslRussian, exceptions: ["server.label"] },
])(
  "Russian $scope strings differ from English except for explicitly shared values",
  ({ english, russian, exceptions }) => {
    const translations: Partial<Record<string, string>> = russian
    const unchanged = Object.entries(english).filter(([key, source]) => translations[key] === source)
    expect(unchanged.map(([key]) => key).sort()).toEqual([...exceptions].sort())
  },
)

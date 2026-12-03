import { expect, test } from "bun:test"
import englishPlugin, { dict as englishShared } from "./en"
import russianPlugin, { dict as russianShared } from "./ru"

const placeholders = (message: string) =>
  Array.from(message.matchAll(/{{\s*([^}]+?)\s*}}/g), ([, name]) => name).sort()

// Hub catalog copy awaiting separate Russian language review.
const hubFallbacks = [
  "catalog.description",
  "catalog.favorite.add",
  "catalog.favorite.remove",
  "catalog.hub.checking",
  "catalog.hub.preview",
  "catalog.hub.invisible",
  "catalog.hub.consent",
  "catalog.hub.install",
  "catalog.hub.installing",
  "catalog.hub.installFailed",
  "catalog.hub.done",
  "catalog.hub.added",
  "catalog.hub.damaged",
  "catalog.hub.blocked",
  "catalog.hub.installed.ready",
  "catalog.hub.installed.blocked",
  "catalog.hub.installed.damaged",
  "catalog.hub.prompt",
  "catalog.hub.details",
  "catalog.hub.retry",
  "catalog.hub.status.loading",
  "catalog.hub.status.disabled",
  "catalog.hub.status.unconfigured",
  "catalog.hub.status.unavailable",
  "catalog.hub.status.invalid",
  "catalog.hub.evidence",
  "catalog.hub.evidenceNone",
  "catalog.hub.reviewDate",
  "catalog.hub.reviewPermissions",
  "catalog.hub.reviewText",
  "catalog.hub.reviewFiles",
  "catalog.hub.reviewExample",
  "catalog.hub.loginomNeeded",
  "catalog.hub.loginomNotNeeded",
  "catalog.hub.noGrant",
  "catalog.hub.version",
  "catalog.hub.size",
  "catalog.hub.bytes",
  "catalog.hub.network",
  "catalog.hub.internetNeeded",
  "catalog.hub.offline",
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

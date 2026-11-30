import { expect, test } from "bun:test"
import { Schema } from "effect"
import { History } from "./package-model"

test("package history preserves the previous account's entries when upgrading the store", () => {
  const connection = JSON.stringify(["https://loginom.test/", "analyst"])

  const items = [{
    package: { name: "Copy.lgp", path: "/user/Copy.lgp", folder: "/user", modified: "2026-02-03T14:30:00.000Z", size: 4 },
    usedAt: 123,
  }]

  const persisted = Schema.decodeUnknownSync(History)({ connection, items })

  expect(Schema.encodeSync(History)(persisted)).toEqual({ accounts: { [connection]: items } })
})

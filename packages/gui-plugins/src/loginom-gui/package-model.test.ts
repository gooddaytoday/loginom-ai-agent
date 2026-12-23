import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { History, nextFolder, packageAge, searchPackages, unreadFolders, withFolder, type Age, type Folders } from "./package-model"

test("package history preserves the previous account's entries when upgrading the store", () => {
  const connection = JSON.stringify(["https://loginom.test/", "analyst"])

  const items = [{
    package: { name: "Copy.lgp", path: "/user/Copy.lgp", folder: "/user", modified: "2026-02-03T14:30:00.000Z", size: 4 },
    usedAt: 123,
  }]

  const persisted = Schema.decodeUnknownSync(History)({ connection, items })

  expect(Schema.encodeSync(History)(persisted)).toEqual({ accounts: { [connection]: items } })
})

const entry = (folder: string, name: string) => ({
  name,
  path: `${folder}/${name}`,
  folder,
  modified: "2026-02-03T14:30:00.000Z",
  size: 4,
})

const read = (folder: string, names: string[], children: string[], readAt: number) => ({
  packages: names.map((name) => entry(folder, name)),
  folders: children.map((name) => ({ name, path: `${folder}/${name}` })),
  readAt,
})

describe("folders the package picker reads", () => {
  const none = new Set<string>()
  const visit = 10_000_000

  const folders: Folders = {
    "/user": read("/user", ["Sales.lgp"], ["Archive", "Drafts"], visit),
    "/user/Archive": read("/user/Archive", ["Old sales.lgp"], [], visit - 400_000),
    "/common": read("/common", [], [], visit - 1000),
  }

  test("reads the open folder first, then unread and stale ones, and stops", () => {
    expect(nextFolder({}, "/user", visit, none)).toBe("/user")
    expect(nextFolder(folders, "/common", visit, none)).toBe("/common")
    expect(nextFolder(folders, "/user", visit, none)).toBe("/user/Archive")
    expect(nextFolder(folders, "/user", visit, new Set(["/user/Archive"]))).toBe("/user/Drafts")
    expect(nextFolder(folders, "/user", visit, new Set(["/user/Archive", "/user/Drafts"]))).toBeUndefined()
  })

  test("a search covers every folder that was read, and only folders that still exist", () => {
    expect(searchPackages(folders, "SALES").map((item) => item.path)).toEqual([
      "/user/Sales.lgp",
      "/user/Archive/Old sales.lgp",
    ])

    // "Drafts" was never read, so the search says it is not complete.
    expect(unreadFolders(folders)).toBe(1)

    const after = withFolder(folders, "/user", read("/user", ["Sales.lgp"], ["Drafts"], visit), visit)

    expect(Object.keys(after).toSorted()).toEqual(["/common", "/user"])
    expect(searchPackages(after, "sales")).toHaveLength(1)
  })
})

test.each<[string, Age]>([
  ["2026-12-23T09:00:00", "today"],
  ["2026-12-22T23:59:00", "week"],
  ["2026-12-17T00:00:00", "week"],
  ["2026-12-16T12:00:00", "month"],
  ["2026-11-01T12:00:00", "earlier"],
  ["not a date", "earlier"],
])("a package changed at %s is listed under %s", (modified, age) => {
  expect(packageAge(modified, new Date("2026-12-23T12:00:00"))).toBe(age)
})

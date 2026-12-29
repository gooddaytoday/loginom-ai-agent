import { expect, test } from "bun:test"
import { findPackages, packageListHandlers } from "../src/package-list"
import { type FolderListing, type FolderReadResult, packageConnectionError, type ReadFolder } from "@loginom-ai-agent/loginom-host/package-folder"

const folder = (name: string, path: string): FolderListing["entries"][number] => ({ kind: "folder", name, path })
const pkg = (name: string, path: string) => ({
  kind: "package" as const,
  name,
  path,
  sizeBytes: 7,
  modifiedAt: "2026-02-03T14:30:00.000Z",
})

function call(signal = new AbortController().signal) {
  return {
    signal,
    error(type: string, ...[message]: [string, ...unknown[]]): never {
      throw Object.assign(Error(message), { type })
    },
  }
}

function fixture() {
  const requests: ReadFolder[] = []
  const table = new Map<string, FolderListing>([
    [
      "/user",
      {
        folder: "/user",
        slow: false,
        entries: [
          folder("one", "/user/one"),
          folder("two", "/user/two"),
          pkg("Продажи.lgp", "/user/Продажи.lgp"),
          pkg("Другой.lgp", "/user/Другой.lgp"),
        ],
      },
    ],
    ["/user/one", { folder: "/user/one", slow: true, entries: [] }],
    [
      "/user/two",
      { folder: "/user/two", slow: false, entries: [pkg("Годовые продажи.lgp", "/user/two/Годовые продажи.lgp")] },
    ],
  ])
  const view: { state: string; failure?: string } = { state: "ready" }
  const host = {
    async generation() {
      const reason = packageConnectionError(view)
      if (reason) throw Error(reason)
      return 11
    },
    async read(input: ReadFolder, signal: AbortSignal): Promise<FolderReadResult> {
      signal.throwIfAborted()
      requests.push(input)
      const result = table.get(input.folder)
      if (!result) throw Error("private host error")
      const listings = input.query === undefined ? [result] : [...table.values()].map(page => ({
        ...page, entries: page.entries.filter(entry => entry.kind === "package"),
      }))
      return { listings, skippedFolders: [], truncated: false }
    },
  }
  return { rpc: packageListHandlers(host), host, table, requests, view }
}

test("list and search reject a previous connection without reading the new account", async () => {
  const f = fixture()
  const input = { folder: "/user", generation: 11, text: "", recursive: true }
  const first = await f.rpc.search(input, call())
  if (!("cursor" in first) || !first.cursor) throw Error("Expected cursor")

  f.host.generation = async () => 12
  await expect(f.rpc.list(input, call())).rejects.toMatchObject({ type: "connection_changed" })
  await expect(f.rpc.search(input, call())).rejects.toMatchObject({ type: "connection_changed" })
  await expect(f.rpc.search({ ...input, cursor: first.cursor }, call())).rejects.toMatchObject({
    type: "connection_changed",
  })
  expect(f.requests).toEqual([{ folder: "/user", generation: 11, query: "" }])

  const ongoing = fixture()
  const read = ongoing.host.read
  ongoing.host.read = async (input, signal) => {
    const result = await read(input, signal)
    ongoing.host.generation = async () => 12
    return result
  }
  await expect(ongoing.rpc.search(input, call())).rejects.toMatchObject({ type: "connection_changed" })
})

test("list reads only the requested folder", async () => {
  const f = fixture()
  const result = f.table.get("/user")
  if (!result) throw Error("Expected fixture folder")
  expect(await f.rpc.list({ folder: "/user" }, call())).toEqual(result)
  expect(f.requests).toEqual([{ folder: "/user", generation: 11 }])
})

test("recursive search filters pages and reuses one host read for every cursor", async () => {
  const f = fixture()
  const input = { folder: "/user", text: " ПРОДАЖИ ", recursive: false }
  const expected = [pkg("Продажи.lgp", "/user/Продажи.lgp")]
  expect(await f.rpc.search(input, call())).toEqual({ folder: "/user", entries: expected, slow: false })
  expect(f.requests.map((x) => x.folder)).toEqual(["/user"])

  const first = await f.rpc.search({ ...input, recursive: true }, call())
  if (!("cursor" in first) || !first.cursor) throw Error("Expected cursor")
  expect(first).toMatchObject({ folder: "/user", entries: expected, slow: false })
  expect(f.requests.map((x) => x.folder)).toEqual(["/user", "/user"])
  const second = await f.rpc.search({ ...input, recursive: true, cursor: first.cursor }, call())
  if (!("cursor" in second) || !second.cursor) throw Error("Expected cursor")
  expect(second).toMatchObject({ folder: "/user/one", entries: [], slow: true })
  expect(await f.rpc.search({ ...input, recursive: true, cursor: second.cursor }, call())).toEqual({
    folder: "/user/two",
    entries: [pkg("Годовые продажи.lgp", "/user/two/Годовые продажи.lgp")],
    slow: false,
  })
  expect(f.requests).toEqual([{ folder: "/user", generation: 11 }, { folder: "/user", generation: 11, query: input.text }])
})

test("every cursor page includes the skipped folders from the partial search", async () => {
  const f = fixture()
  const read = f.host.read
  f.host.read = async (input, signal) => ({ ...await read(input, signal), skippedFolders: ["/user/denied"], truncated: true })
  const input = { folder: "/user", text: "", recursive: true }
  const first = await f.rpc.search(input, call())
  expect(first).toMatchObject({ skippedFolders: ["/user/denied"], truncated: true })
  if (!("cursor" in first) || !first.cursor) throw Error("Expected cursor")
  const second = await f.rpc.search({ ...input, cursor: first.cursor }, call())
  expect(second).toMatchObject({ skippedFolders: ["/user/denied"], truncated: true })
  if (!("cursor" in second) || !second.cursor) throw Error("Expected cursor")
  expect(await f.rpc.search({ ...input, cursor: second.cursor }, call())).toEqual({
    folder: "/user/two", entries: [pkg("Годовые продажи.lgp", "/user/two/Годовые продажи.lgp")],
    slow: false, skippedFolders: ["/user/denied"], truncated: true,
  })
  expect(f.requests).toHaveLength(1)
})

test("canceling a recursive search aborts the host read", async () => {
  const f = fixture()
  const input = { folder: "/user", text: "", recursive: true }
  const active = Promise.withResolvers<void>()
  const read = f.host.read
  f.host.read = async (input, signal) => {
    await read(input, signal)
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      active.resolve()
    })
  }
  const stop = new AbortController()
  const pending = f.rpc.search(input, call(stop.signal))
  await active.promise
  stop.abort(Error("user canceled"))
  await expect(pending).rejects.toThrow("user canceled")
  expect(f.requests).toHaveLength(1)
})

test("a session limit produces the approved client message", async () => {
  const f = fixture()
  f.host.read = async () => {
    throw Error("LOGINOM_SESSION_LIMIT")
  }
  await expect(f.rpc.list({ folder: "/common" }, call())).rejects.toMatchObject({
    type: "session_limit",
    message: "Сейчас заняты все сессии Loginom вашей организации",
  })
  await expect(f.rpc.list({ folder: "/common", locale: "en" }, call())).rejects.toMatchObject({
    type: "session_limit",
    message: "All Loginom sessions in your organization are in use.",
  })
  await expect(
    f.rpc.search({ folder: "/common", locale: "en", text: "", recursive: true, cursor: crypto.randomUUID() }, call()),
  ).rejects.toMatchObject({
    type: "search_expired",
    message: "The search ended or the connection changed. Start a new search.",
  })
})

for (const { state, failure, type } of [
  { state: "unconfigured", type: "not_connected" },
  { state: "recoverable-error", type: "recovering" },
  { state: "starting", type: "connecting" },
  { state: "pending", type: "connecting" },
  { state: "recoverable-error", failure: "LOGINOM_RUNTIME_START_FAILED", type: "connection_failed" },
  { state: "recoverable-error", failure: "LOGINOM_STORE_READ_FAILED", type: "connection_failed" },
]) {
  test(`list and search expose ${state} ${failure ?? ""} as ${type}`, async () => {
    const f = fixture()
    f.view.state = state
    f.view.failure = failure
    await expect(f.rpc.list({ folder: "/user" }, call())).rejects.toMatchObject({ type })
    await expect(f.rpc.search({ folder: "/user", text: "", recursive: true }, call())).rejects.toMatchObject({ type })
    expect(f.requests).toEqual([])
  })
}

test("a failed settings change leaves the ready connection usable for the picker", async () => {
  const f = fixture()
  f.view.failure = "LOGINOM_RUNTIME_START_FAILED"
  const listing = f.table.get("/user")
  if (!listing) throw Error("Expected fixture folder")
  expect(await f.rpc.list({ folder: "/user" }, call())).toEqual(listing)
  expect(f.requests).toHaveLength(1)
})

test("a cursor expires when the connection generation changes", async () => {
  const f = fixture()
  const input = { folder: "/user", text: "", recursive: true }
  const first = await f.rpc.search(input, call())
  if (!("cursor" in first) || !first.cursor) throw Error("Expected cursor")
  f.host.generation = async () => 12
  await expect(f.rpc.search({ ...input, cursor: first.cursor }, call())).rejects.toMatchObject({ type: "search_expired" })
  expect(f.requests).toHaveLength(1)
})

const find = (f: ReturnType<typeof fixture>, input: { name: string; folder?: string }) =>
  findPackages(input, new AbortController().signal, f.host)

test("the agent finds packages by a part of the name in the person's own folder, the newest first", async () => {
  const f = fixture()
  f.table.set("/user/one", {
    folder: "/user/one",
    slow: false,
    entries: [{ ...pkg("Продажи 2026.lgp", "/user/one/Продажи 2026.lgp"), modifiedAt: "2026-05-01T08:00:00.000Z" }],
  })
  expect(await find(f, { name: "продажи" })).toEqual({
    packages: [
      { path: "/user/one/Продажи 2026.lgp", modifiedAt: "2026-05-01T08:00:00.000Z" },
      { path: "/user/Продажи.lgp", modifiedAt: "2026-02-03T14:30:00.000Z" },
      { path: "/user/two/Годовые продажи.lgp", modifiedAt: "2026-02-03T14:30:00.000Z" },
    ],
  })
  expect(f.requests).toEqual([{ folder: "/user", generation: 11, query: "продажи" }])
})

test("the agent hears that nothing was found, and where it looked", async () => {
  const f = fixture()
  expect(await find(f, { name: "Склад", folder: "/user/two/" })).toEqual({
    packages: [],
    note: expect.stringMatching(/^No package with this name was found in \/user\/two\. .*\/common.*attached.*local_package_path/),
  })
  expect(f.requests).toEqual([{ folder: "/user/two", generation: 11, query: "Склад" }])
})

test("the agent hears that a search was cut off and which folders could not be read", async () => {
  const f = fixture()
  const read = f.host.read
  f.host.read = async (input, signal) => ({ ...(await read(input, signal)), truncated: true })
  expect(await find(f, { name: "Другой" })).toEqual({
    packages: [{ path: "/user/Другой.lgp", modifiedAt: "2026-02-03T14:30:00.000Z" }],
    incomplete: expect.stringContaining("Not every subfolder was read"),
  })
  f.host.read = async (input, signal) => ({
    ...(await read(input, signal)), skippedFolders: ["/user/denied"], truncated: true,
  })
  expect(await find(f, { name: "Склад" })).toEqual({
    packages: [],
    note: expect.any(String),
    incomplete: expect.stringContaining("Not every subfolder was read"),
    unreadFolders: ["/user/denied"],
  })
})

test("the agent gets the 20 newest packages and the number of the others", async () => {
  const f = fixture()
  f.table.set("/user/one", {
    folder: "/user/one",
    slow: false,
    entries: Array.from({ length: 23 }, (_, index) => {
      const day = String(index + 1).padStart(2, "0")
      return { ...pkg(`Отчёт ${day}.lgp`, `/user/one/Отчёт ${day}.lgp`), modifiedAt: `2026-03-${day}T00:00:00.000Z` }
    }),
  })
  const found = await find(f, { name: "отчёт" })
  expect(found).toMatchObject({ more: 3 })
  expect(found.packages).toHaveLength(20)
  expect([found.packages[0]?.path, found.packages[19]?.path]).toEqual(["/user/one/Отчёт 23.lgp", "/user/one/Отчёт 04.lgp"])
})

test("the agent's search needs a connection", async () => {
  const f = fixture()
  f.view.state = "unconfigured"
  await expect(find(f, { name: "продажи" })).rejects.toThrow("LOGINOM_CONFIG_REQUIRED")
  expect(f.requests).toEqual([])
})

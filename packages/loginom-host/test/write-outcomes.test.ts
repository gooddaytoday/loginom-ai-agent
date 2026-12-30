import { afterEach, expect, test } from "bun:test"
import { createHash, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { writeOutcomes } from "../src/connection/write-outcomes"

const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const server = digest("https://loginom.example")
const owner = digest("chat-with-the-lost-copy")
const other = digest("chat-that-copies-again")
const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function journal() {
  const directory = await mkdtemp(join(tmpdir(), "loginom-write-outcomes-"))
  directories.push(directory)
  return { directory, writes: await writeOutcomes(join(directory, "write-outcomes")) }
}

function copy(chat: string, call: string) {
  return {
    chat, server, generation: 1, turn: "msg_" + call, call, effect: "package" as const, operation: "dock_prepare",
    paths: [], copyRetryKey: digest("retry:" + call), copyScope: digest("scope"),
    receipt: { owner: randomUUID(), operationID: call, fresh: true },
    baseline: { document: null, workflow: null, packagePath: "/user/P2a.lgp", savedDigest: null, draft: false },
  }
}

async function lostCopy(writes: Awaited<ReturnType<typeof journal>>["writes"]) {
  const started = await writes.begin(copy(owner, "lost-copy"))
  await writes.dispatch(started)
  writes.release(started)
  const lost = writes.find(owner, started.id)
  if (!lost) throw Error("The lost copy has no record")
  return lost
}

const node = (chat: string, call: string, path: string) => ({ ...copy(chat, call), effect: "node" as const,
  operation: "dock_node_apply", paths: [path], copyRetryKey: undefined, copyScope: undefined,
  baseline: { document: null, workflow: null, packagePath: path, savedDigest: null, draft: false } })
type Journal = Awaited<ReturnType<typeof journal>>["writes"]
async function lost(writes: Journal, input: Parameters<Journal["begin"]>[0]) {
  const entry = await writes.begin(input)
  await writes.dispatch(entry)
  writes.release(entry)
  return entry
}

// Owner decision look-and-continue (2026-12-23). In the Beta 33 conversations met the old refusal and 27 of them never
// wrote again; one finished upload held a package for two days.
test("a write with an unknown outcome holds no later write of any conversation, before and after a restart", async () => {
  const { directory, writes } = await journal()
  const path = "/user/P2a.lgp"
  const upload = { ...node(owner, "lost-upload", path), effect: "other" as const, operation: "dock_artifact_deliver" }
  const save = { ...node(owner, "lost-save", path), effect: "save" as const, operation: "package.save_checkpoint" }
  const draft = { ...node(owner, "lost-draft", path), paths: [], baseline: { ...node(owner, "", path).baseline, packagePath: null, draft: true } }
  for (const input of [node(owner, "lost-node", path), upload, save, draft, { ...copy(owner, "lost-copy"), paths: [path] }]) await lost(writes, input)
  expect(writes.pending(owner)).toHaveLength(5)

  for (const current of [writes, await writeOutcomes(join(directory, "write-outcomes"))])
    for (const chat of [owner, other]) {
      const next = `${chat === owner ? "own" : "other"}-${current === writes ? "live" : "restarted"}`
      for (const input of [node(chat, next + "-node", path), { ...copy(chat, next + "-copy"), paths: [path] }, copy(chat, next + "-pathless"),
        { ...save, chat, call: next + "-save" }]) {
        const admitted = await current.begin(input, { waitMs: 0 })
        await current.finish(admitted, "applied")
        current.release(admitted)
      }
    }
  // The records stay: the card and the settlement of the same operation still find them.
  expect(writes.pending(owner)).toHaveLength(5)
})

test("a write that runs right now is waited for and then refused as busy, never as uncertain", async () => {
  const { writes } = await journal()
  const running = await writes.begin(node(owner, "running", "/user/A.lgp"))
  await writes.dispatch(running)
  await expect(writes.begin(node(other, "elsewhere", "/user/B.lgp"), { waitMs: 0 })).resolves.toMatchObject({ chat: other })
  await expect(writes.begin(node(other, "late", "/user/A.lgp"), { waitMs: 60 })).rejects.toMatchObject({
    message: "LOGINOM_PACKAGE_BUSY", details: { reason: expect.stringContaining("повторите") } })
  await expect(writes.begin(node(other, "stopped", "/user/A.lgp"), { stopped: () => true })).rejects.toThrow("LOGINOM_PACKAGE_BUSY")

  const waiting = writes.begin(node(other, "waits", "/user/A.lgp"))
  setTimeout(() => writes.release(running), 80)
  await expect(waiting).resolves.toMatchObject({ chat: other, status: "not_applied" })
})

test("a cleared write is resolved by the user and accepts no file contents", async () => {
  const { directory, writes } = await journal()
  const unknown = await lostCopy(writes)
  expect(await writes.clear(unknown)).toBe(true)
  const cleared = writes.find(owner, unknown.id)
  expect(cleared).toMatchObject({ status: "resolved_by_user", clearedByUser: true, acceptedTargets: [] })
  expect(cleared?.settledAt).toBeGreaterThan(unknown.createdAt)
  expect(writes.pending(owner)).toEqual([])
  expect(writes.canReaccept(cleared!)).toBe(false)
  expect(writes.resumeAcceptances(owner)).toEqual({ savedFile: false, packageCopy: false })
  const next = await writes.begin(copy(other, "next-copy"))
  expect(next.checkedTargets).toBeUndefined()

  const restarted = await writeOutcomes(join(directory, "write-outcomes"))
  expect(restarted.find(owner, unknown.id)).toMatchObject({
    status: "resolved_by_user", clearedByUser: true, settledAt: cleared?.settledAt,
  })
})

test("a manual clear refuses a settled, already cleared, stale or checked write", async () => {
  const { writes } = await journal()
  const started = await writes.begin(copy(owner, "applied-copy"))
  await writes.finish(started, "applied")
  writes.release(started)
  const applied = writes.find(owner, started.id)!
  expect(await writes.clear(applied)).toBe(false)
  expect(writes.find(owner, started.id)).toEqual(applied)

  const lost = await lostCopy(writes)
  expect(writes.reserveCheck(lost)).toBe(true)
  // A check in progress owns the record; the clear neither waits for it nor overrides its verdict.
  expect(await writes.clear(lost)).toBe(false)
  expect(writes.find(owner, lost.id)).toEqual(lost)
  writes.release(lost)

  expect(await writes.clear(lost)).toBe(true)
  const cleared = writes.find(owner, lost.id)!
  expect(await writes.clear(lost)).toBe(false)
  expect(await writes.clear(cleared)).toBe(false)
  expect(writes.find(owner, lost.id)).toEqual(cleared)
})

test("D41 a new agent copy avoids only the paths of writes that run right now on the same server", async () => {
  const { writes } = await journal()
  await lost(writes, node(owner, "lost-node", "/user/P2a — правка агента.lgp"))
  const running = await writes.begin(node(other, "running-node", "/user/P2a — правка агента 2.lgp"))
  expect(writes.reservedPaths(server)).toEqual(["/user/P2a — правка агента 2.lgp"])
  expect(writes.reservedPaths(server, running.id)).toEqual([])
  expect(writes.reservedPaths(digest("https://another.example"))).toEqual([])
})

test("an old unknown record of a server file download no longer holds the chat or its package", async () => {
  const { directory, writes } = await journal()
  const step = (operation: string, operationID: string) => ({
    chat: owner, server, generation: 1, turn: "msg", call: operationID, effect: "other" as const, operation, paths: ["/user/a.lgp"],
    receipt: { owner: randomUUID(), operationID, fresh: true },
    baseline: { document: "document", workflow: "workflow", packagePath: "/user/a.lgp", savedDigest: null, draft: false },
  })
  const download = await writes.begin(step("dock_storage_download_start", "download"))
  await writes.dispatch(download)
  writes.release(download)
  expect(writes.pending(owner)).toHaveLength(1)

  const reopened = await writeOutcomes(join(directory, "write-outcomes"))
  expect(reopened.pending(owner)).toEqual([])
  const delivery = await reopened.begin(step("dock_artifact_deliver", "delivery"))
  await reopened.dispatch(delivery)
  reopened.release(delivery)
  // A real write keeps its unknown outcome across the same restart.
  expect((await writeOutcomes(join(directory, "write-outcomes"))).pending(owner)).toHaveLength(1)
})

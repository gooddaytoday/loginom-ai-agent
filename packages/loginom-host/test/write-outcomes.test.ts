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

// A Package Copy of a fresh chat knows no copy paths yet, so it conflicts with every unsettled write on the server.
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

test("clearing an unknown write by hand lets another conversation copy the same package", async () => {
  const { directory, writes } = await journal()
  const lost = await lostCopy(writes)
  expect(lost.status).toBe("unknown")
  await expect(writes.begin(copy(other, "blocked-copy"))).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
  expect(writes.blockers(other, server).map((entry) => entry.id)).toEqual([lost.id])
  expect(writes.blockers(owner, server)).toEqual([])
  expect(writes.blockers(other, digest("https://another.example"))).toEqual([])

  expect(await writes.clear(lost)).toBe(true)

  const cleared = writes.find(owner, lost.id)
  expect(cleared).toMatchObject({ status: "resolved_by_user", clearedByUser: true, acceptedTargets: [] })
  expect(cleared?.settledAt).toBeGreaterThan(lost.createdAt)
  expect(writes.pending(owner)).toEqual([])
  expect(writes.hasPending(server)).toBe(false)
  expect(writes.blockers(other, server)).toEqual([])
  // No file was read, so nothing counts as accepted content of the package.
  expect(writes.canReaccept(cleared!)).toBe(false)
  expect(writes.resumeAcceptances(owner)).toEqual({ savedFile: false, packageCopy: false })
  const next = await writes.begin(copy(other, "next-copy"))
  expect(next).toMatchObject({ status: "not_applied", chat: other })
  expect(next.checkedTargets).toBeUndefined()

  const restarted = await writeOutcomes(join(directory, "write-outcomes"))
  expect(restarted.find(owner, lost.id)).toMatchObject({
    status: "resolved_by_user", clearedByUser: true, settledAt: cleared?.settledAt,
  })
  expect(restarted.hasPending(server)).toBe(false)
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

// D41 live B17 №2/№3: unknown writes of an earlier day still held the first two copy paths of the package; a new copy
// must not take them. The records stay as they are: only the user clears them.
test("D41 reserved paths are the paths of active or unknown writes on the same server", async () => {
  const { writes } = await journal()
  const node = (chat: string, call: string, path: string) => ({ ...copy(chat, call), effect: "node" as const, operation: "dock_node_apply", paths: [path],
    copyRetryKey: undefined, copyScope: undefined, baseline: { document: null, workflow: null, packagePath: path, savedDigest: null, draft: false } })
  const lost = await writes.begin(node(owner, "lost-node", "/user/P2a — правка агента.lgp"))
  await writes.dispatch(lost)
  writes.release(lost)
  const done = await writes.begin(node(owner, "done-node", "/user/P2a — правка агента 5.lgp"))
  await writes.finish(done, "applied")
  writes.release(done)
  const running = await writes.begin(node(other, "running-node", "/user/P2a — правка агента 2.lgp"))
  expect(writes.reservedPaths(server).sort()).toEqual(["/user/P2a — правка агента 2.lgp", "/user/P2a — правка агента.lgp"])
  expect(writes.reservedPaths(server, running.id)).toEqual(["/user/P2a — правка агента.lgp"])
  expect(writes.reservedPaths(digest("https://another.example"))).toEqual([])
  expect(writes.find(owner, lost.id)?.status).toBe("unknown")
})

// D41 (function 7) live B17 №3: another conversation's unknown write blocked a node write, the refusal named no operation,
// so the step card had nothing to check and showed only a later «Unknown node operation». The refusal of a blocked call now
// names the call's own operation and marks it blocked; a copy keeps its own reference, an own write names its original.
test("D41 a write blocked by another conversation names its own operation and is marked blocked", async () => {
  const { writes } = await journal()
  const node = (chat: string, call: string) => ({ ...copy(chat, call), effect: "node" as const, operation: "dock_node_apply",
    paths: ["/user/P2a — правка агента.lgp"], copyRetryKey: undefined, copyScope: undefined,
    baseline: { document: null, workflow: null, packagePath: "/user/P2a — правка агента.lgp", savedDigest: null, draft: false } })
  const lost = await writes.begin(node(owner, "lost-node"))
  await writes.dispatch(lost)
  writes.release(lost)
  await expect(writes.begin(node(other, "blocked-node"))).rejects.toMatchObject({
    message: "LOGINOM_CALL_UNCERTAIN", details: { checkWriteOutcome: true, operationId: "blocked-node", blocked: true } })
  await expect(writes.begin(node(owner, "own-node"))).rejects.toMatchObject({ details: { operationId: "lost-node" } })
  await expect(writes.begin(node(owner, "own-node"))).rejects.not.toMatchObject({ details: { blocked: true } })
  await expect(writes.begin(copy(other, "blocked-copy"))).rejects.not.toMatchObject({ details: { operationId: expect.anything() } })
})

// D41 (function 7): with two unknown writes of another conversation, the card offers first the one that refused the call.
test("D41 the write that refused a call is its first blocker; a running write of another conversation is not one", async () => {
  const { writes } = await journal()
  const node = (chat: string, call: string, path: string) => ({ ...copy(chat, call), effect: "node" as const,
    operation: "dock_node_apply", paths: [path], copyRetryKey: undefined, copyScope: undefined,
    baseline: { document: null, workflow: null, packagePath: path, savedDigest: null, draft: false } })
  for (const [call, path] of [["lost-first", "/user/A.lgp"], ["lost-second", "/user/B.lgp"]] as const) {
    const lost = await writes.begin(node(owner, call, path))
    await writes.dispatch(lost)
    writes.release(lost)
  }
  const [first, second] = writes.blockers(other, server)
  expect(writes.blockers(other, server).map((entry) => entry.paths)).toEqual([["/user/A.lgp"], ["/user/B.lgp"]])
  await expect(writes.begin(node(other, "blocked-b", "/user/B.lgp"))).rejects.toMatchObject({ details: { blocked: true } })
  expect(writes.blockers(other, server, "blocked-b").map((entry) => entry.id)).toEqual([second.id, first.id])
  expect(writes.blockers(other, server, "another-call").map((entry) => entry.id)).toEqual([first.id, second.id])

  const running = await writes.begin(node(owner, "running", "/user/C.lgp"))
  await expect(writes.begin(node(other, "waits", "/user/C.lgp"))).rejects.not.toMatchObject({ details: { blocked: true } })
  await expect(writes.begin(node(other, "waits", "/user/C.lgp"))).rejects.not.toMatchObject({ details: { operationId: expect.anything() } })
  writes.release(running)
})

// A copy that another conversation's unknown write refused did not remember which one, so its card offered to clear the
// oldest unknown write of the whole server. The user cleared unrelated writes and the package stayed blocked.
test("a refused copy offers first the write that refused it", async () => {
  const { writes } = await journal()
  const node = (call: string, path: string) => ({ ...copy(owner, call), effect: "node" as const,
    operation: "dock_node_apply", paths: [path], copyRetryKey: undefined, copyScope: undefined,
    baseline: { document: null, workflow: null, packagePath: path, savedDigest: null, draft: false } })
  for (const [call, path] of [["unrelated", "/user/A.lgp"], ["holder", "/user/P2a.lgp"]] as const) {
    const lost = await writes.begin(node(call, path))
    await writes.dispatch(lost)
    writes.release(lost)
  }
  const again = { ...copy(other, "copy"), paths: ["/user/P2a.lgp"] }
  await expect(writes.begin(again)).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
  const [offered] = writes.blockers(other, server, "copy")
  expect(offered.receipt.operationID).toBe("holder")
  expect(await writes.clear(offered)).toBe(true)
  await expect(writes.begin(again)).resolves.toMatchObject({ chat: other, status: "not_applied" })
})

// An upload puts a file into the server storage and names the package only because it was open. Its lost outcome matters
// to the conversation that would send the file again, never to another conversation that works with the package.
test("an unknown upload holds its own conversation, not the package for the others", async () => {
  const { directory, writes } = await journal()
  const step = (chat: string, call: string, operation: string) => ({ ...copy(chat, call), effect: "other" as const, operation,
    paths: ["/user/P2a.lgp"], copyRetryKey: undefined, copyScope: undefined })
  const upload = await writes.begin(step(owner, "upload", "dock_artifact_deliver"))
  // A running call still keeps the others out.
  await expect(writes.begin({ ...copy(other, "early"), paths: ["/user/P2a.lgp"] })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
  await writes.dispatch(upload)
  writes.release(upload)

  const reopened = await writeOutcomes(join(directory, "write-outcomes"))
  expect(reopened.blockers(other, server)).toEqual([])
  for (const next of [{ ...copy(other, "copy"), paths: ["/user/P2a.lgp"] }, step(other, "node", "dock_node_apply"), copy(other, "fresh")]) {
    const admitted = await reopened.begin(next)
    await reopened.finish(admitted, "applied")
    reopened.release(admitted)
  }
  await expect(reopened.begin(step(owner, "again", "dock_artifact_deliver"))).rejects.toMatchObject({ details: { operationId: "upload" } })
  expect(reopened.pending(owner)).toHaveLength(1)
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
  expect(reopened.hasPending(server)).toBe(false)
  const delivery = await reopened.begin(step("dock_artifact_deliver", "delivery"))
  await reopened.dispatch(delivery)
  reopened.release(delivery)
  // A real write keeps its unknown outcome across the same restart.
  expect((await writeOutcomes(join(directory, "write-outcomes"))).pending(owner)).toHaveLength(1)
})

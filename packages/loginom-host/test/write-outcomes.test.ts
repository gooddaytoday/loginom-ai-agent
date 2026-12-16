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

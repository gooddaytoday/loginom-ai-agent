import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { exportReceipts } from "../src/export-receipts"
import { temporaryData } from "./fixture/temporary-data"

const node = { document_id: "doc", workflow_id: "workflow", node_id: "node" }
const receipt = {
  artifact_id: "artifact",
  destination: "/exports/отчёт.txt",
  bytes: 0,
  sha256: "a".repeat(64),
  verification_id: "op:export-download",
  name: "отчёт.txt",
  node,
}

test("the first confirming turn keeps the artifact; a recreated runtime can reuse its native verification ID", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const repeated = SessionMessage.ID.make("msg_repeated")
  expect(await exportReceipts(temp.directory).record(sessionID, first, receipt)).toBe("recorded")

  const reopened = exportReceipts(temp.directory)
  const copied = { ...receipt, destination: "/exports/…ёт.txt" }
  expect(reopened.original(sessionID, copied)).toEqual(receipt)
  expect(reopened.original(Session.ID.create(), copied)).toBeUndefined()
  expect(reopened.original(sessionID, { ...copied, verification_id: "another-verification" })).toBeUndefined()
  expect(await reopened.record(sessionID, repeated, receipt)).toBe("duplicate")
  expect(reopened.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  expect(reopened.turn({ sessionID, messageID: repeated })).toEqual({ files: [] })
  const next = { ...receipt, artifact_id: "recreated-runtime-artifact" }
  expect(await reopened.record(sessionID, repeated, next)).toBe("recorded")
  expect(reopened.turn({ sessionID, messageID: repeated })).toEqual({ files: [next] })
  const fork = Session.ID.create()
  reopened.inherit(fork, [receipt])
  reopened.remove(sessionID)
  expect(reopened.turn({ sessionID, messageID: first })).toBeUndefined()
  const afterDeletion = exportReceipts(temp.directory)
  expect(afterDeletion.original(fork, copied)).toEqual(receipt)
  afterDeletion.remove(fork)
  expect(afterDeletion.original(fork, copied)).toBeUndefined()
})

test("the first confirmation keeps its turn when the journal refuses it, recovers, or refuses a repeat", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const next = SessionMessage.ID.make("msg_next")
  const store = exportReceipts(temp.directory)
  store.start(sessionID, first)
  store.start(sessionID, next)
  using lock = new Database(join(temp.directory, "exports.sqlite"))
  const locked = async <Value>(run: () => Promise<Value>) => {
    lock.exec("BEGIN IMMEDIATE")
    try {
      return await run()
    } finally {
      lock.exec("ROLLBACK")
    }
  }
  const file = (artifact_id: string) => ({ ...receipt, artifact_id })

  expect(await locked(() => store.record(sessionID, first, file("same-turn")))).toBeUndefined()
  expect(await store.record(sessionID, first, file("same-turn"))).toBe("duplicate")
  expect(await locked(() => store.record(sessionID, first, file("next-turn")))).toBeUndefined()
  // A Location plugin rebuilt in the same process still sees the confirmation its journal refused.
  expect(await exportReceipts(temp.directory).record(sessionID, next, file("next-turn"))).toBe("duplicate")
  expect(await locked(() => store.record(sessionID, first, file("refused-twice")))).toBeUndefined()
  expect(await locked(() => store.record(sessionID, next, file("refused-twice")))).toBe("duplicate")
  expect(await store.record(sessionID, first, file("refused-repeat"))).toBe("recorded")
  expect(await locked(() => store.record(sessionID, next, file("refused-repeat")))).toBe("duplicate")
  expect(store.turn({ sessionID, messageID: first })).toEqual({
    files: [file("same-turn"), file("next-turn"), file("refused-repeat")],
  })
  expect(await store.record(sessionID, next, file("refused-twice"))).toBe("duplicate")
  expect(store.turn({ sessionID, messageID: first })?.files.at(-1)).toEqual(file("refused-twice"))
  expect(store.turn({ sessionID, messageID: next })).toEqual({ files: [] })

  store.remove(sessionID)
  expect(await store.record(sessionID, next, file("same-turn"))).toBe("recorded")
})

test("journal removal reports unavailable storage so deletion can be retried", async () => {
  await using temp = await temporaryData()
  await mkdir(join(temp.directory, "exports.sqlite"))
  const sessionID = Session.ID.create()
  const messageID = SessionMessage.ID.make("msg_turn")
  const store = exportReceipts(temp.directory)
  expect(() => store.start(sessionID, messageID)).not.toThrow()
  expect(await store.record(sessionID, messageID, receipt)).toBeUndefined()
  expect(store.turn({ sessionID, messageID })).toBeUndefined()
  expect(() => store.remove(sessionID)).toThrow("Loginom export journal unavailable")
})

test("after cache turnover, an abandoned confirmation does not claim a later turn", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const next = SessionMessage.ID.make("msg_next")
  const store = exportReceipts(temp.directory)
  store.start(sessionID, first)
  const saved = { ...receipt, artifact_id: "saved" }
  expect(await store.record(sessionID, first, saved)).toBe("recorded")
  {
    using lock = new Database(join(temp.directory, "exports.sqlite"))
    lock.exec("BEGIN IMMEDIATE")
    // The refused write has no journal row and the caller abandons the result before publishing a tool step.
    expect(await store.record(sessionID, first, receipt)).toBeUndefined()
  }
  for (let index = 0; index < 64; index++) {
    await store.record(sessionID, next, { ...receipt, artifact_id: `other-${index}` })
  }
  expect(await store.record(sessionID, next, receipt)).toBe("recorded")
  expect(await store.record(sessionID, next, saved)).toBe("duplicate")
  expect(store.turn({ sessionID, messageID: first })).toEqual({ files: [saved] })
})

test("the shared journal preserves earlier Location receipts and removes only the deleted session", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const unrelated = Session.ID.create()
  const messageID = SessionMessage.ID.make("msg_turn")
  const legacy = exportReceipts(join(temp.directory, "a".repeat(64)))
  expect(await legacy.record(sessionID, messageID, receipt)).toBe("recorded")
  expect(await legacy.record(unrelated, messageID, receipt)).toBe("recorded")

  const shared = exportReceipts(temp.directory)
  shared.start(sessionID, messageID)
  expect(shared.turn({ sessionID, messageID })).toEqual({ files: [receipt] })
  expect(shared.original(sessionID, { ...receipt, destination: "/exports/…" })).toEqual(receipt)
  const next = { ...receipt, artifact_id: "after-move" }
  expect(await shared.record(sessionID, messageID, next)).toBe("recorded")
  expect(shared.turn({ sessionID, messageID })).toEqual({ files: [receipt, next] })

  shared.remove(sessionID)
  expect(shared.turn({ sessionID, messageID })).toBeUndefined()
  expect(legacy.turn({ sessionID, messageID })).toBeUndefined()
  expect(shared.turn({ sessionID: unrelated, messageID })).toEqual({ files: [receipt] })
})

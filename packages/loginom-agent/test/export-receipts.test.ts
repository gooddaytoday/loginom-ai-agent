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
  expect(exportReceipts(temp.directory).record(sessionID, first, receipt)).toBe("recorded")

  const reopened = exportReceipts(temp.directory)
  const copied = { ...receipt, destination: "/exports/…ёт.txt" }
  expect(reopened.original(sessionID, copied)).toEqual(receipt)
  expect(reopened.original(Session.ID.create(), copied)).toBeUndefined()
  expect(reopened.original(sessionID, { ...copied, verification_id: "another-verification" })).toBeUndefined()
  expect(reopened.record(sessionID, repeated, receipt)).toBe("duplicate")
  expect(reopened.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  expect(reopened.turn({ sessionID, messageID: repeated })).toEqual({ files: [] })
  const next = { ...receipt, artifact_id: "recreated-runtime-artifact" }
  expect(reopened.record(sessionID, repeated, next)).toBe("recorded")
  expect(reopened.turn({ sessionID, messageID: repeated })).toEqual({ files: [next] })
  reopened.remove(sessionID)
  expect(reopened.turn({ sessionID, messageID: first })).toBeUndefined()
})

test("journal start, record, lookup and removal are best effort on storage failure", async () => {
  await using temp = await temporaryData()
  await mkdir(join(temp.directory, "exports.sqlite"))
  const sessionID = Session.ID.create()
  const messageID = SessionMessage.ID.make("msg_turn")
  const store = exportReceipts(temp.directory)
  expect(() => store.start(sessionID, messageID)).not.toThrow()
  expect(store.record(sessionID, messageID, receipt)).toBeUndefined()
  expect(store.turn({ sessionID, messageID })).toBeUndefined()
  expect(() => store.remove(sessionID)).not.toThrow()
})

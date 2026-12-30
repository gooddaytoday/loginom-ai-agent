import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Schema } from "effect"
import { downloadsFolder, exportReceipts, exportSummary, profileExportReceipts, removeExportReceipts } from "../src/export-receipts"
import { ServiceHost } from "../src/host"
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

test("a CLI profile keeps reading and deleting receipts already stored under its data directory", async () => {
  await using temp = await temporaryData()
  const previous = exportReceipts(join(temp.directory, "loginom", "export-receipts"))
  const sessionID = Session.ID.create()
  const messageID = SessionMessage.ID.make("msg_previous")
  expect(previous.record(sessionID, messageID, receipt)).toBe("recorded")

  const host = await ServiceHost.start({ data: join(temp.directory, "cli-profile") })
  try {
    expect(profileExportReceipts().turn({ sessionID, messageID })).toEqual({ files: [receipt] })
    removeExportReceipts(sessionID)
    expect(previous.turn({ sessionID, messageID })).toBeUndefined()
  } finally {
    await host.close()
  }
})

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
  const locked = <Value>(run: () => Value) => {
    lock.exec("BEGIN IMMEDIATE")
    try {
      return run()
    } finally {
      lock.exec("ROLLBACK")
    }
  }
  const file = (artifact_id: string) => ({ ...receipt, artifact_id })

  expect(locked(() => store.record(sessionID, first, file("same-turn")))).toBeUndefined()
  expect(store.record(sessionID, first, file("same-turn"))).toBe("duplicate")
  expect(locked(() => store.record(sessionID, first, file("next-turn")))).toBeUndefined()
  // A Location plugin rebuilt in the same process still sees the confirmation its journal refused.
  expect(exportReceipts(temp.directory).record(sessionID, next, file("next-turn"))).toBe("duplicate")
  expect(locked(() => store.record(sessionID, first, file("refused-twice")))).toBeUndefined()
  expect(locked(() => store.record(sessionID, next, file("refused-twice")))).toBe("duplicate")
  expect(store.record(sessionID, first, file("refused-repeat"))).toBe("recorded")
  expect(locked(() => store.record(sessionID, next, file("refused-repeat")))).toBe("duplicate")
  expect(store.turn({ sessionID, messageID: first })).toEqual({
    files: [file("same-turn"), file("next-turn"), file("refused-repeat")],
  })
  expect(store.record(sessionID, next, file("refused-twice"))).toBe("duplicate")
  expect(store.turn({ sessionID, messageID: first })?.files.at(-1)).toEqual(file("refused-twice"))
  expect(store.turn({ sessionID, messageID: next })).toEqual({ files: [] })

  store.remove(sessionID)
  expect(store.record(sessionID, next, file("same-turn"))).toBe("recorded")
})

test("journal removal reports unavailable storage so deletion can be retried", async () => {
  await using temp = await temporaryData()
  await mkdir(join(temp.directory, "exports.sqlite"))
  const sessionID = Session.ID.create()
  const messageID = SessionMessage.ID.make("msg_turn")
  const store = exportReceipts(temp.directory)
  expect(() => store.start(sessionID, messageID)).not.toThrow()
  expect(store.record(sessionID, messageID, receipt)).toBeUndefined()
  expect(store.turn({ sessionID, messageID })).toBeUndefined()
  expect(() => store.remove(sessionID)).toThrow("Loginom export journal unavailable")
})

test("the first confirmed receipt survives reopening when its tool result could not be published", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const next = SessionMessage.ID.make("msg_next")
  const store = exportReceipts(temp.directory)
  const localPath = join(temp.directory, "first", receipt.name)
  const lookup = { sessionID, artifactId: receipt.artifact_id, name: receipt.name }
  store.start(sessionID, first)
  {
    using lock = new Database(join(temp.directory, "exports.sqlite"))
    lock.exec("BEGIN IMMEDIATE")
    // The refused write has no journal row and the caller abandons the result before publishing a tool step.
    expect(store.record(sessionID, first, receipt, localPath)).toBeUndefined()
  }
  const reopened = exportReceipts(temp.directory)
  expect(reopened.localFile(lookup)).toBeNull()
  expect(reopened.record(
    sessionID,
    next,
    { ...receipt, destination: "/exports/later.txt" },
    join(temp.directory, "later", receipt.name),
  )).toBe("duplicate")
  expect(reopened.localFile(lookup)).toEqual({ path: localPath })
  expect(reopened.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  expect(reopened.turn({ sessionID, messageID: next })).toEqual({ files: [] })
  using confirmations = new Database(join(temp.directory, "export-confirmations.sqlite"), { readonly: true })
  expect(confirmations.query("SELECT COUNT(*) AS count FROM export_artifacts").get()).toEqual({ count: 0 })
})

test.each(["current", "legacy"] as const)("a repeat while the %s reserve is locked keeps the first local file", async (mode) => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const repeated = SessionMessage.ID.make("msg_repeated")
  const store = exportReceipts(temp.directory)
  const firstPath = join(temp.directory, "first", receipt.name)
  const repeatedPath = join(temp.directory, "repeated", receipt.name)
  const repeat = { ...receipt, destination: "/exports/repeated.txt" }
  const lookup = { sessionID, artifactId: receipt.artifact_id, name: receipt.name }
  store.start(sessionID, first)
  {
    using lock = new Database(join(temp.directory, "exports.sqlite"), { create: false })
    lock.exec("BEGIN IMMEDIATE")
    expect(store.record(sessionID, first, receipt, firstPath)).toBeUndefined()
  }
  const reopened = exportReceipts(temp.directory)
  {
    using lock = new Database(join(temp.directory, "export-confirmations.sqlite"), { create: false })
    if (mode === "legacy") lock.exec("PRAGMA journal_mode = DELETE")
    lock.exec("BEGIN EXCLUSIVE")
    expect(reopened.record(sessionID, repeated, repeat, repeatedPath)).toBe(
      mode === "current" ? "duplicate" : "unavailable",
    )
    expect(reopened.localFile(lookup)).toEqual(mode === "current" ? { path: firstPath } : null)
  }
  expect(reopened.record(sessionID, repeated, repeat, repeatedPath)).toBe("duplicate")
  expect(reopened.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  expect(reopened.turn({ sessionID, messageID: repeated })).toEqual({ files: [] })
  expect(reopened.localFile(lookup)).toEqual({ path: firstPath })
})

test("an exclusive lock on a pre-WAL reserve still allows a new artifact in the main journal", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const next = SessionMessage.ID.make("msg_next")
  const repeated = SessionMessage.ID.make("msg_repeated")
  const legacy = join(temp.directory, "legacy")
  const reserve = join(legacy, "exports.sqlite")
  const firstPath = join(temp.directory, "first", receipt.name)
  // The old reserve used the same rollback journal schema as the primary. Seed it independently
  // so the new store has never seen the first confirmation before the lock.
  expect(exportReceipts(legacy).record(sessionID, first, receipt, firstPath)).toBe("recorded")

  const store = exportReceipts(temp.directory, reserve)
  const fresh = { ...receipt, artifact_id: "new-artifact" }
  const localPath = join(temp.directory, fresh.name)
  const lookup = { sessionID, artifactId: receipt.artifact_id, name: receipt.name }
  {
    using lock = new Database(reserve, { create: false })
    expect(lock.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" })
    lock.exec("BEGIN EXCLUSIVE")
    expect(store.record(sessionID, next, fresh, localPath)).toBe("recorded")
    using main = new Database(join(temp.directory, "exports.sqlite"), { readonly: true })
    expect(
      main.query("SELECT message FROM export_artifacts WHERE session = ? AND artifact = ?")
        .get(sessionID, fresh.artifact_id),
    ).toEqual({ message: next })
    store.record(sessionID, repeated, { ...receipt, destination: "/exports/repeated.txt" }, localPath)
    expect(store.turn({ sessionID, messageID: repeated })).toEqual({ files: [], incomplete: true })
    expect(store.allowsMetadata({ sessionID, messageID: repeated }, receipt.artifact_id)).toBe(false)
    expect(store.localFile(lookup)).toBeNull()
  }

  const reopened = exportReceipts(temp.directory, reserve)
  expect(reopened.turn({ sessionID, messageID: next })).toEqual({ files: [fresh] })
  expect(reopened.localFile({ sessionID, artifactId: fresh.artifact_id, name: fresh.name })).toEqual({ path: localPath })
  expect(reopened.localFile(lookup)).toEqual({ path: firstPath })
  expect(reopened.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  expect(reopened.turn({ sessionID, messageID: repeated })).toEqual({ files: [] })
  const echoedExport = Schema.decodeUnknownSync(SessionMessage.Assistant)({
    id: "msg_echo",
    type: "assistant",
    time: { created: 0 },
    agent: "build",
    model: { providerID: "test", id: "fixture" },
    content: [{
      type: "tool",
      id: "repeat",
      name: "loginom_dock_node_status",
      time: { created: 0 },
      state: {
        status: "completed",
        input: {},
        content: [{ type: "text", text: "Export completed" }],
        metadata: { loginom: {
          v: 1, operationId: "op", state: "settled", status: "SUCCEEDED",
          export: {
            artifactId: receipt.artifact_id, name: receipt.name, bytes: receipt.bytes, sha256: receipt.sha256,
            destination: "/exports/repeated.txt", verificationId: receipt.verification_id,
            node: { documentId: node.document_id, workflowId: node.workflow_id, nodeId: node.node_id },
          },
        } },
      },
    }],
  })
  expect(exportSummary([echoedExport], []).files).toHaveLength(1)
  expect(exportSummary([echoedExport], [], {
    allowsMetadata: (id) => reopened.allowsMetadata({ sessionID, messageID: repeated }, id),
  })).toEqual({ files: [] })
})

test("the journal records exports while confirmations are locked and deletion remains retryable", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const first = SessionMessage.ID.make("msg_first")
  const next = SessionMessage.ID.make("msg_next")
  const store = exportReceipts(temp.directory)
  const localPath = join(temp.directory, receipt.name)
  store.start(sessionID, first)
  {
    using lock = new Database(join(temp.directory, "exports.sqlite"), { create: false })
    lock.exec("BEGIN IMMEDIATE")
    expect(store.record(sessionID, first, { ...receipt, artifact_id: "pending" })).toBeUndefined()
  }
  {
    using lock = new Database(join(temp.directory, "export-confirmations.sqlite"), { create: false })
    lock.exec("BEGIN EXCLUSIVE")
    expect(store.record(sessionID, first, receipt, localPath)).toBe("recorded")
    expect(store.localFile({ sessionID, artifactId: receipt.artifact_id, name: receipt.name })).toEqual({ path: localPath })
    expect(() => store.remove(sessionID)).toThrow("Loginom export journal unavailable")
    expect(store.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  }
  {
    // The main journal alone owns this receipt. An unreadable journal cannot establish a new owner.
    using lock = new Database(join(temp.directory, "exports.sqlite"), { create: false })
    lock.exec("BEGIN EXCLUSIVE")
    expect(store.record(sessionID, next, receipt)).toBe("unavailable")
  }
  expect(store.record(sessionID, next, receipt)).toBe("duplicate")
  expect(store.turn({ sessionID, messageID: next })).toEqual({ files: [] })
  expect(store.turn({ sessionID, messageID: first })).toEqual({ files: [receipt] })
  store.remove(sessionID)
  expect(store.turn({ sessionID, messageID: first })).toBeUndefined()
  expect(store.record(sessionID, next, receipt)).toBe("recorded")
})

test("the shared journal preserves earlier Location receipts and removes only the deleted session", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const unrelated = Session.ID.create()
  const messageID = SessionMessage.ID.make("msg_turn")
  const legacy = exportReceipts(join(temp.directory, "a".repeat(64)))
  expect(legacy.record(sessionID, messageID, receipt)).toBe("recorded")
  expect(legacy.record(unrelated, messageID, receipt)).toBe("recorded")

  const shared = exportReceipts(temp.directory)
  shared.start(sessionID, messageID)
  expect(shared.turn({ sessionID, messageID })).toEqual({ files: [receipt] })
  expect(shared.original(sessionID, { ...receipt, destination: "/exports/…" })).toEqual(receipt)
  const next = { ...receipt, artifact_id: "after-move" }
  expect(shared.record(sessionID, messageID, next)).toBe("recorded")
  expect(shared.turn({ sessionID, messageID })).toEqual({ files: [receipt, next] })

  shared.remove(sessionID)
  expect(shared.turn({ sessionID, messageID })).toBeUndefined()
  expect(legacy.turn({ sessionID, messageID })).toBeUndefined()
  expect(shared.turn({ sessionID: unrelated, messageID })).toEqual({ files: [receipt] })
})

test("a download puts the exact bytes of this conversation's file beside existing names without overwriting", async () => {
  await using temp = await temporaryData()
  const sessionID = Session.ID.create()
  const store = exportReceipts(temp.directory)
  const bytes = new Uint8Array([0, 255, 13, 10, 208, 176])
  const file = { ...receipt, name: "отчёт.xlsx", bytes: bytes.length }
  const localPath = join(temp.directory, "artifact", file.name)
  const downloads = join(temp.directory, "Downloads")
  await mkdir(join(temp.directory, "artifact"))
  await Bun.write(localPath, bytes)
  expect(store.record(sessionID, SessionMessage.ID.make("msg_export"), file, localPath)).toBe("recorded")
  const lookup = { sessionID, artifactId: file.artifact_id, name: file.name }

  expect(await store.download(lookup, downloads)).toEqual({ path: join(downloads, "отчёт.xlsx") })
  await Bun.write(join(downloads, "отчёт.xlsx"), "edited by the person")
  expect(await store.download(lookup, downloads)).toEqual({ path: join(downloads, "отчёт (2).xlsx") })
  expect(await store.download(lookup, downloads)).toEqual({ path: join(downloads, "отчёт (3).xlsx") })
  expect(await Bun.file(join(downloads, "отчёт.xlsx")).text()).toBe("edited by the person")
  expect(await Bun.file(join(downloads, "отчёт (2).xlsx")).bytes()).toEqual(bytes)

  // Another conversation, an unknown artifact or another name gets nothing.
  expect(await store.download({ ...lookup, sessionID: Session.ID.create() }, downloads)).toBeNull()
  expect(await store.download({ ...lookup, artifactId: "unknown" }, downloads)).toBeNull()
  expect(await store.download({ ...lookup, name: "other.xlsx" }, downloads)).toBeNull()
})

test("the downloads folder follows the Linux desktop's own setting", () => {
  const home = "/data/person"
  expect(downloadsFolder("linux", home, 'XDG_DOWNLOAD_DIR="$HOME/Загрузки"\n')).toBe("/data/person/Загрузки")
  expect(downloadsFolder("linux", home, 'XDG_DOWNLOAD_DIR="/data/in"\n')).toBe("/data/in")
  expect(downloadsFolder("linux", home, "")).toBe("/data/person/Downloads")
  expect(downloadsFolder("darwin", home, 'XDG_DOWNLOAD_DIR="/data/in"\n')).toBe("/data/person/Downloads")
})

import assert from "node:assert/strict"
import test from "node:test"
import { verifyAttachments } from "./attachments.mjs"

const id = "msg_original"
const name = "fixture.txt"
const mime = "text/plain"
const data = Buffer.from("B3.3 attachment bytes").toString("base64")
const original = { id, parts: [{ type: "file", filename: name, mime, data }] }
const inline = { name, mime, data, source: { type: "inline" } }
const migrated = { id, type: "user", files: [inline] }

test("counts the migrated attachment on its original message", () => {
  assert.equal(verifyAttachments(original, migrated), 1)
})

test("rejects attachment names and bytes that survive only in text", () => {
  assert.throws(
    () => verifyAttachments(original, { id, type: "user", text: `${name} ${data}` }),
    /migrated attachments differ/,
  )
})

test("rejects an attachment on a different message", () => {
  assert.throws(() => verifyAttachments(original, { ...migrated, id: "msg_other" }), /migrated attachments differ/)
})

test("rejects a matching name with different attachment bytes", () => {
  assert.throws(
    () => verifyAttachments(original, { ...migrated, files: [{ ...inline, data: "bmV3" }] }),
    /migrated attachments differ/,
  )
})

const override = "data:text/plain;base64,bmV3"

test("rejects a URI source that overrides otherwise matching inline bytes", () => {
  const file = { ...inline, source: { type: "uri", uri: override } }
  assert.throws(() => verifyAttachments(original, { ...migrated, files: [file] }), /migrated attachments differ/)
})

test("rejects a top-level URI that overrides otherwise matching inline bytes", () => {
  const file = { ...inline, uri: override }
  assert.throws(() => verifyAttachments(original, { ...migrated, files: [file] }), /migrated attachments differ/)
})

test("rejects an empty mention that drops the inline attachment from the composer", () => {
  const file = { ...inline, mention: { start: 0, end: 0, text: "" } }
  assert.throws(() => verifyAttachments(original, { ...migrated, files: [file] }), /migrated attachments differ/)
})

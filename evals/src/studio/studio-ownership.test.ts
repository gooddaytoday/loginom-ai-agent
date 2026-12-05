import { expect, test } from "bun:test"
import { readStudioResponse, settleAttemptResources } from "./attempt"

test("a name collision never authorizes deleting a Studio folder", async () => {
  const reply = JSON.stringify({ folderCreation: "not-requested", error: "STUDIO_FILE_ATTEMPT_CONFLICT" })
  let cleanup: (() => Promise<boolean>) | undefined
  let deleted = false
  expect(() => readStudioResponse("prepare", 2, reply, creation => {
    if (creation === "confirmed") cleanup = async () => {
      deleted = true
      return true
    }
  })).toThrow("STUDIO_FILE_ATTEMPT_CONFLICT")

  expect((await settleAttemptResources(undefined, cleanup)).cleanup.studioFolder).toBeNull()
  expect(deleted).toBe(false)
})

test("a confirmed Studio creation can be cleaned after a later upload failure", () => {
  const reply = JSON.stringify({ folderCreation: "confirmed", error: "Studio upload failed" })
  const receipts: string[] = []
  expect(() => readStudioResponse("prepare", 2, reply, creation => { receipts.push(creation) }))
    .toThrow("Studio upload failed")
  expect(receipts).toEqual(["confirmed"])
})

test("an unconfirmed Studio creation cannot make preparation succeed", () => {
  const reply = JSON.stringify({ result: { version: "7.4.2" }, folderCreation: "unknown" })
  const receipts: string[] = []
  expect(() => readStudioResponse("prepare", 0, reply, creation => { receipts.push(creation) }))
    .toThrow("folder creation was not confirmed")
  expect(receipts).toEqual(["unknown"])
  expect(() => readStudioResponse("prepare", 2, "", creation => { receipts.push(creation) }))
    .toThrow("no independent UI result")
  expect(receipts).toEqual(["unknown"])
})

test("keeps an independent Studio observation when sign-out fails", () => {
  const result = { version: "7.4.2", graph: { nodes: [], links: [], ports: [] } }
  const reply = JSON.stringify({ folderCreation: "confirmed", result, error: "Studio sign-out was not confirmed" })
  const observations: unknown[] = []
  expect(() => readStudioResponse("prepare", 2, reply, undefined, observation => observations.push(observation)))
    .toThrow("Studio sign-out was not confirmed")
  expect(observations).toEqual([result])
})

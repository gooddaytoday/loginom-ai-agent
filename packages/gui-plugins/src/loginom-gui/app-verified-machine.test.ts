import { expect, test } from "bun:test"
import { Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { Schema } from "effect"
import {
  initialVerification,
  transitionVerification,
  turnStopped,
  verificationAttempt,
  verificationVerdict,
  verificationView,
  type State,
} from "./app-verified-machine"

const report = Schema.decodeUnknownSync(Report)({
  facts: [],
  notVerified: [
    {
      reason: "noSavedFileReadReceipt",
      status: "unconfirmed",
      call: { messageID: "assistant", toolCallID: "save" },
    },
  ],
})

test("retries a failed verification once and ignores results from the previous request", () => {
  let state: State = initialVerification

  expect(verificationAttempt(state)).toBe(1)
  expect(transitionVerification(state, { type: "retry" })).toBe(state)

  state = transitionVerification(state, { type: "failed", attempt: 1 })

  expect(verificationView(state)).toEqual({ failed: true, report: undefined })
  expect(verificationAttempt(state)).toBeUndefined()

  state = transitionVerification(state, { type: "retry" })

  expect(verificationAttempt(state)).toBe(2)
  expect(verificationView(state)).toEqual({ failed: false, report: undefined })
  expect(transitionVerification(state, { type: "retry" })).toBe(state)
  expect(transitionVerification(state, { type: "loaded", attempt: 1, report })).toBe(state)
  expect(transitionVerification(state, { type: "failed", attempt: 1 })).toBe(state)

  state = transitionVerification(state, { type: "loaded", attempt: 2, report })

  expect(verificationView(state)).toEqual({ failed: false, report })
  expect(verificationAttempt(state)).toBeUndefined()
  expect(transitionVerification(state, { type: "failed", attempt: 2 })).toBe(state)
})

test("closing the turn clears the request and ignores a late reply", () => {
  const state = transitionVerification(initialVerification, { type: "disposed" })

  expect(verificationAttempt(state)).toBeUndefined()
  expect(verificationView(state)).toEqual({ failed: false, report: undefined })
  expect(transitionVerification(state, { type: "loaded", attempt: 1, report })).toBe(state)
  expect(transitionVerification(state, { type: "retry" })).toBe(state)
})

const call = { messageID: "assistant", toolCallID: "call" }
const source = { operationId: "operation", ...call }
const read = (rowsRead: number) => ({ kind: "tableRead", port: 0, portGuid: "port", rowsRead, rowCount: 5 })
const run = { kind: "executed", executionId: "run", scope: "activeWorkflow" }
const file = (workflowGuidMatch: boolean | null) => ({
  kind: "savedFileRead",
  nodeCount: 3,
  scope: "package",
  workflowGuidMatch,
  file: { mtime: "2026-01-01T00:00:00.000Z", size: 1, hash: "a".repeat(64) },
})
const unconfirmed = (reason: string) => ({ reason, status: "unconfirmed", call })
const never = (reason: string) => ({ reason, status: "notRequested" })

function checked(evidence: object[], notVerified: object[] = []) {
  return Schema.decodeUnknownSync(Report)({
    facts: evidence.map((item) => ({ evidence: item, source })),
    // The application always reports that the saved version was not run.
    notVerified: [...notVerified, never("noSavedVersionExecutionReceipt")],
  })
}

test.each([
  ["everything read matches", checked([run, read(5), file(true)], [never("noSaveReceipt")]), "ok"],
  ["rows beyond the sample", checked([run, read(0)], [unconfirmed("unreadTableRows")]), "rows"],
  ["a run without receipt beside a confirmed one", checked([run, read(5)], [unconfirmed("noExecutionReceipt")]), "someRuns"],
  ["no run confirmed at all", checked([read(5)], [unconfirmed("noExecutionReceipt")]), "noRunReceipt"],
  ["table not confirmed", checked([run], [unconfirmed("noTableReadReceipt")]), "noTableReceipt"],
  ["save not confirmed", checked([run, read(5)], [unconfirmed("noSaveReceipt")]), "noSaveReceipt"],
  ["graph not read again", checked([run, read(5)], [unconfirmed("noReopenedGraphReadReceipt")]), "noReopenReceipt"],
  ["saved file not read", checked([run, read(5)], [unconfirmed("noSavedFileReadReceipt")]), "noFileReceipt"],
  ["only a failed check", checked([], [unconfirmed("noSaveReceipt")]), "noSaveReceipt"],
  ["turn unavailable", checked([], [unconfirmed("promptUnavailable")]), "unavailable"],
  ["file missing", checked([run, read(5), { kind: "savedFilePresence", fileExists: false }]), "fileMissing"],
  ["file unknown", checked([run, read(5), { kind: "savedFilePresence", fileExists: null }]), "fileUnknown"],
  ["saved nodes differ", checked([run, read(5), file(false)]), "fileDiffers"],
  ["saved nodes not compared", checked([run, read(5), file(null)]), "fileNotCompared"],
  ["nothing was run", checked([{ kind: "saved", path: "/a.lgp" }], [never("noExecutionReceipt")]), "notRun"],
  ["no table was looked at", checked([run], [never("noTableReadReceipt")]), "noTable"],
  ["nothing to report", checked([], [never("noExecutionReceipt")]), undefined],
] as const)("sums up the checks of a turn: %s", (_, input, verdict) => {
  expect(verificationVerdict(input, false)).toBe(verdict)
})

test("a stopped turn says nothing about success, and still names what did not match", () => {
  expect(verificationVerdict(checked([run, read(5)]), true)).toBeUndefined()
  expect(verificationVerdict(checked([run, read(0)], [unconfirmed("unreadTableRows")]), true)).toBeUndefined()
  expect(verificationVerdict(checked([run], [unconfirmed("noSaveReceipt")]), true)).toBe("noSaveReceipt")
})

test("knows a stopped or failed turn from its own answers and its end marker", () => {
  const history = (outcome: string) => [
    { type: "user", id: "one" },
    { type: "idle", id: "idle-one", outcome },
    { type: "user", id: "two" },
    { type: "idle", id: "idle-two", outcome: "succeeded" },
  ]

  expect(turnStopped([], history("succeeded"), "one")).toBe(false)
  expect(turnStopped([], history("interrupted"), "one")).toBe(true)
  expect(turnStopped([], history("failed"), "one")).toBe(true)
  expect(turnStopped([], history("interrupted"), "two")).toBe(false)
  expect(turnStopped([{ error: { type: "aborted" } }], [], "one")).toBe(true)
})

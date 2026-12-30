import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Report, request } from "../src/app-verified-contract"
import { appVerifiedHandler, appVerifiedSummary } from "../src/app-verified"
import type { LoginomEvidence, LoginomMetadata } from "../src/loginom-metadata"

type Evidence = typeof LoginomEvidence.Type

const user = (id: string) => ({ type: "user", id })
const order = { runtimeId: "32ef40ff-08d2-476a-ad73-1ef3feb17ce8", documentId: "doc" }
const step = (
  id: string,
  operationId: string,
  evidence: Evidence | Evidence[],
  receiptWindow?: LoginomMetadata["receiptWindow"],
  saveSource: "original" | "replay" | "inspection" | "unmarked" = "original",
) => {
  const facts = Array.isArray(evidence) ? evidence : [evidence]
  const isSave = facts.some((fact) => fact.kind === "saved")
  const window = receiptWindow ?? (isSave ? { ...order, startSequence: 1, confirmedSequence: 2 } : undefined)
  const verificationRequest =
    isSave && window && saveSource !== "unmarked"
      ? {
          kind: "save",
          original: saveSource === "original",
          runtimeId: window.runtimeId,
          documentId: window.documentId,
          startSequence: window.startSequence,
        }
      : undefined
  return {
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: `${id}-tool`,
        name: !isSave
          ? "loginom_dock_node_wait"
          : saveSource === "inspection"
            ? "loginom_dock_operation_inspect"
            : "loginom_dock_action_run",
        state: {
          status: "completed",
          input: isSave && saveSource !== "inspection" ? { action_key: "package.save_checkpoint" } : undefined,
          metadata: {
            generation: 4,
            loginom: {
              v: 1,
              operationId,
              state: "settled",
              status: "SUCCEEDED",
              evidence: facts,
              receiptWindow: window,
              verificationRequest,
            },
          },
        },
      },
    ],
  }
}
const executed = { kind: "executed", executionId: "execution", scope: "activeWorkflow" } satisfies Evidence
const saved = { kind: "saved", path: "/analyst/result.lgp" } satisfies Evidence
const fileFound = { kind: "savedFilePresence", fileExists: true } satisfies Evidence
const reopened = { kind: "reopenedGraphRead", scope: "activeWorkflow", nodeCount: 2 } satisfies Evidence
const savedFileRead = {
  kind: "savedFileRead",
  scope: "package",
  nodeCount: 2,
  workflowGuidMatch: true,
  file: { mtime: "2026-11-27T15:00:00.000Z", size: 1024, hash: "b".repeat(64) },
} satisfies Evidence
type Gap = ReturnType<typeof appVerifiedSummary>["notVerified"][number]
const notRequested = (reason: Gap["reason"]): Gap => ({ reason, status: "notRequested" })
const unconfirmed = (reason: Gap["reason"], call?: Gap["call"]): Gap => ({ reason, status: "unconfirmed", call })
const ref = (messageID: string, toolCallID: string) => ({ messageID, toolCallID })

function ambiguousSave(id: string, original = true) {
  return {
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: id + "-tool",
        name: "loginom_dock_action_run",
        state: {
          status: "error",
          input: { action_key: "package.save_checkpoint", parameters: { path: saved.path } },
          metadata: {
            generation: 4,
            loginom: {
              v: 1,
              operationId: "save-1",
              state: "settled",
              status: "AMBIGUOUS",
              kind: "save",
              verificationRequest: { kind: "save", original, ...order, startSequence: 5 },
            },
          },
        },
      },
    ],
  }
}

test("a later turn reports when its inspection confirms the original ambiguous Save", () => {
  const window = { ...order, startSequence: 5, confirmedSequence: 12 }
  const inspection = step("inspection", "save-1", saved, window, "inspection")
  const history = [user("first"), ambiguousSave("save"), user("second"), inspection]
  const first = appVerifiedSummary(history, "first")
  expect(first.facts).toEqual([])
  expect(first.notVerified).toContainEqual(unconfirmed("noSaveReceipt", ref("save", "save-tool")))

  const second = appVerifiedSummary(history, "second")
  expect(second.facts).toContainEqual({
    evidence: saved,
    source: { operationId: "save-1", ...ref("inspection", "inspection-tool") },
    saveConfirmedLater: true,
  })
  expect(second.notVerified.some(({ reason }) => reason === "noSaveReceipt")).toBe(false)
})

test.each([
  { title: "another operation", operationId: "foreign-save", path: saved.path },
  { title: "another file", operationId: "save-1", path: "/analyst/other.lgp" },
])("an inspection of $title does not confirm the earlier Save", ({ operationId, path }) => {
  const window = { ...order, startSequence: 5, confirmedSequence: 12 }
  const history = [
    user("first"),
    ambiguousSave("save"),
    user("second"),
    step("inspection", operationId, { ...saved, path }, window, "inspection"),
  ]
  const report = appVerifiedSummary(history, "second")
  expect(report.facts).toEqual([])
  expect(report.notVerified).toContainEqual(notRequested("noSaveReceipt"))
})

test("replaying or inspecting an already resolved Save does not add another turn summary fact", () => {
  const window = { ...order, startSequence: 5, confirmedSequence: 12 }
  const first = [user("first"), ambiguousSave("save")]
  const replay = step("replay", "save-1", saved, window, "replay")
  expect(appVerifiedSummary([...first, user("second"), replay], "second").facts).toEqual([])

  const history = [
    ...first,
    user("second"),
    step("inspection", "save-1", saved, window, "inspection"),
    user("third"),
    step("reinspect", "save-1", saved, window, "inspection"),
  ]
  expect(appVerifiedSummary(history, "third").facts).toEqual([])
})

test("saved-file evidence belongs to the original Save turn, not a later inspection or replay", () => {
  const evidence = [saved, reopened, fileFound, savedFileRead]
  const history = [
    user("original"),
    step("save", "save-op", evidence),
    user("later-inspect"),
    step("inspect", "save-op", evidence, undefined, "inspection"),
    user("later-replay"),
    step("replay", "save-op", evidence, undefined, "replay"),
  ]
  const original = appVerifiedSummary(history, "original")
  expect(original.facts.map(({ evidence }) => evidence)).toEqual(evidence)
  expect(original.notVerified.some(({ reason }) => reason === "noSavedFileReadReceipt")).toBe(false)
  for (const prompt of ["later-inspect", "later-replay"]) {
    const later = appVerifiedSummary(history, prompt)
    expect(later.facts).toEqual([])
    expect(later.notVerified).toContainEqual({ reason: "noSavedFileReadReceipt", status: "notRequested" })
  }
})

test.each([undefined, null, false, true])("Save without a file-read receipt reports the gap (presence %s)", (fileExists) => {
  const evidence: Evidence[] = [saved]
  if (fileExists !== undefined) evidence.push({ kind: "savedFilePresence", fileExists })
  const result = appVerifiedSummary([user("prompt"), step("save", "save-op", evidence)], "prompt")
  expect(result.facts.map(({ evidence }) => evidence)).toEqual(evidence)
  expect(result.notVerified).toContainEqual({
    reason: "noSavedFileReadReceipt", status: "unconfirmed", call: ref("save", "save-tool"),
  })
})

test("the path and file-read fact both need file presence and reopening", () => {
  for (const evidence of [
    [saved, fileFound, savedFileRead],
    [saved, reopened, savedFileRead],
    [saved, reopened, { kind: "savedFilePresence", fileExists: null }, savedFileRead],
    [saved, reopened, { kind: "savedFilePresence", fileExists: false }, savedFileRead],
  ] satisfies Evidence[][]) {
    const result = appVerifiedSummary([user("prompt"), step("save", "save-op", evidence)], "prompt")

    expect(result.facts.find(({ evidence }) => evidence.kind === "saved")).toMatchObject({ evidence: saved })
    expect(result.facts.find(({ evidence }) => evidence.kind === "saved")).not.toHaveProperty("savePathConfirmed")
    expect(result.facts.map(({ evidence }) => evidence)).not.toContainEqual(savedFileRead)
    expect(result.notVerified).not.toContainEqual(expect.objectContaining({ reason: "noSavedFileReadReceipt" }))
  }
})

test("file presence confirms a path only for the reopened Save from the same admission", () => {
  const first = { ...order, startSequence: 4, confirmedSequence: 5 }
  const other = { ...order, documentId: "other", startSequence: 4, confirmedSequence: 5 }
  const history = [
    user("prompt"),
    step("save", "save-op", [saved, reopened], first),
    step("other-save", "save-op", [saved, fileFound, savedFileRead], other),
  ]
  const facts = () => appVerifiedSummary(history, "prompt").facts
  const saves = () => facts().filter(({ evidence }) => evidence.kind === "saved")
  const fileReads = () => facts().filter(({ evidence }) => evidence.kind === "savedFileRead")

  expect(saves()).toHaveLength(2)
  expect(saves()).not.toContainEqual(expect.objectContaining({ savePathConfirmed: true }))
  expect(fileReads()).toEqual([])

  history.push(step("inspect", "save-op", [saved, fileFound, savedFileRead], { ...first, confirmedSequence: 6 }, "inspection"))

  expect(saves()).toEqual([
    expect.objectContaining({
      evidence: saved,
      savePathConfirmed: true,
      source: expect.objectContaining({ messageID: "save" }),
    }),
    expect.objectContaining({ evidence: saved, source: expect.objectContaining({ messageID: "other-save" }) }),
  ])
  expect(saves()[1]).not.toHaveProperty("savePathConfirmed")
  expect(fileReads()).toEqual([
    expect.objectContaining({ evidence: savedFileRead, source: expect.objectContaining({ messageID: "inspect" }) }),
  ])
})

test("turn summary cites the read step and does not inherit launches or saves from other turns", () => {
  const read = {
    kind: "tableRead",
    port: 0,
    portGuid: "port",
    rowsRead: 2,
    rowCount: 12,
    executionId: "execution",
  } satisfies Evidence
  expect(
    appVerifiedSummary(
      [
        user("old"),
        step("launch", "old-execution", executed),
        user("prompt"),
        step("read", "read-op", read),
        step("poll", "read-op", read),
        user("next"),
        step("save", "save-op", saved),
      ],
      "prompt",
    ),
  ).toEqual({
    facts: [{ evidence: read, source: { operationId: "read-op", messageID: "read", toolCallID: "read-tool" } }],
    notVerified: [
      unconfirmed("unreadTableRows", ref("read", "read-tool")),
      notRequested("noExecutionReceipt"),
      notRequested("noSaveReceipt"),
      notRequested("noReopenedGraphReadReceipt"),
      notRequested("noSavedFileReadReceipt"),
      notRequested("noSavedVersionExecutionReceipt"),
    ],
  })
})

test("save and workspace execution are separate and do not prove the saved version ran", () => {
  const history = [user("prompt"), step("save", "save-op", saved)]
  expect(appVerifiedSummary(history, "prompt").notVerified).toEqual([
    unconfirmed("noSavedFileReadReceipt", ref("save", "save-tool")),
    notRequested("noTableReadReceipt"),
    notRequested("noExecutionReceipt"),
    notRequested("noReopenedGraphReadReceipt"),
    notRequested("noSavedVersionExecutionReceipt"),
  ])
  const result = appVerifiedSummary([...history, step("launch", "launch-op", executed)], "prompt")
  expect(result.facts.map(({ evidence }) => evidence)).toEqual([saved, executed])
  expect(result.notVerified).toEqual([
    unconfirmed("noSavedFileReadReceipt", ref("save", "save-tool")),
    notRequested("noTableReadReceipt"),
    notRequested("noReopenedGraphReadReceipt"),
    notRequested("noSavedVersionExecutionReceipt"),
  ])
  expect(appVerifiedSummary(history, "missing")).toEqual({ facts: [], notVerified: [unconfirmed("promptUnavailable")] })
})

test("only disjoint receipt ranges in the same runtime and document prove order relative to Save", () => {
  const launch = (id: string, startSequence: number, confirmedSequence: number, identity = order) =>
    step(id, id, { ...executed, executionId: id }, { ...identity, startSequence, confirmedSequence })
  const save = step("save", "save-op", saved, { ...order, startSequence: 20, confirmedSequence: 30 })
  const history = [
    user("prompt"),
    save,
    launch("old-poll", 10, 19),
    launch("foreign-doc", 31, 35, { ...order, documentId: "other" }),
    launch("new-runtime", 31, 35, { ...order, runtimeId: "c58fbbe2-0983-44dc-ba70-abfcd876c880" }),
    launch("overlap", 19, 25),
    launch("new", 31, 35),
  ]
  const facts = appVerifiedSummary(history, "prompt").facts
  expect(facts.slice(1).map((fact) => fact.relativeToSave)).toEqual([
    { timing: "before", source: facts[0]?.source },
    undefined,
    undefined,
    undefined,
    { timing: "after", source: facts[0]?.source },
  ])
})

test("an attempted check without a receipt is unconfirmed, not unrequested", () => {
  const history = [
    user("prompt"),
    {
      type: "assistant",
      id: "failed",
      content: [
        {
          type: "tool" as const,
          id: "apply",
          name: "loginom_dock_node_apply",
          state: { status: "error", input: { finish: "execute", read: { ports: [] } } },
        },
        {
          type: "tool" as const,
          id: "save",
          name: "loginom_dock_action_run",
          state: { status: "error", input: { action_key: "package.save_as" } },
        },
      ],
    },
  ]
  expect(appVerifiedSummary(history, "prompt").notVerified).toEqual([
    unconfirmed("noExecutionReceipt", ref("failed", "apply")),
    unconfirmed("noSaveReceipt", ref("failed", "save")),
    unconfirmed("noReopenedGraphReadReceipt", ref("failed", "save")),
    unconfirmed("noSavedFileReadReceipt", ref("failed", "save")),
    notRequested("noTableReadReceipt"),
    notRequested("noSavedVersionExecutionReceipt"),
  ])
})

test("a successful wait settles only its operation; another failed node keeps both gaps including its default read", () => {
  const launch = (id: string, operationId: string, state: "running" | "settled") => ({
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: id + "-tool",
        name: "loginom_dock_node_apply",
        state: {
          status: state === "running" ? "completed" : "error",
          input: { finish: "execute", target: { type: "transform.calculator" } },
          metadata: { generation: 4, loginom: { v: 1, operationId, attempt: 1, state } },
        },
      },
    ],
  })
  const read = { kind: "tableRead", port: 0, portGuid: "port", rowsRead: 2, rowCount: 2 } satisfies Evidence
  const wait = {
    type: "assistant",
    id: "wait",
    content: [
      {
        type: "tool" as const,
        id: "wait-tool",
        name: "loginom_dock_node_wait",
        state: {
          status: "completed",
          metadata: {
            generation: 4,
            loginom: {
              v: 1,
              operationId: "ok",
              attempt: 1,
              state: "settled",
              status: "SUCCEEDED",
              evidence: [executed, read],
            },
          },
        },
      },
    ],
  }
  const result = appVerifiedSummary(
    [user("prompt"), launch("started", "ok", "running"), wait, launch("bad", "failed", "settled")],
    "prompt",
  )
  expect(result.facts.map(({ evidence }) => evidence)).toEqual([executed, read])
  expect(result.notVerified.filter(({ status }) => status === "unconfirmed")).toEqual([
    unconfirmed("noExecutionReceipt", ref("bad", "bad-tool")),
    unconfirmed("noTableReadReceipt", ref("bad", "bad-tool")),
  ])
})

test("summary RPC reads only the confirmed session in its Location", async () => {
  const decode = Schema.decodeUnknownSync(request)
  const input = decode({ sessionID: "ses_session", promptID: "msg_old_prompt" })
  let reads = 0

  const run = appVerifiedHandler(
    {
      turnMessages: async (target) => {
        reads++
        expect(target).toEqual(input)
        return [user(input.promptID), step("save", "save-op", saved)]
      },
    },
    async (sessionID) => {
      if (sessionID === "ses_lookup_failed") throw new Error("Session lookup failed")

      return sessionID === input.sessionID
    },
    async function* () {
      throw new Error("A turn without a late inspection must not read earlier messages")
    },
  )

  expect((await run(input)).facts.map(({ evidence }) => evidence)).toEqual([saved])

  for (const sessionID of ["ses_another", "ses_lookup_failed"]) {
    expect(await run(decode({ ...input, sessionID }))).toEqual({
      facts: [],
      notVerified: [unconfirmed("promptUnavailable")],
    })
  }

  expect(reads).toBe(1)
})

test("summary RPC confirms Save using older stored messages and returns the inspection as its source", async () => {
  const input = Schema.decodeUnknownSync(request)({ sessionID: "ses_session", promptID: "msg_second" })
  const inspection = step("inspection", "save-1", saved, { ...order, startSequence: 5, confirmedSequence: 12 }, "inspection")
  const run = appVerifiedHandler(
    { turnMessages: async () => [user(input.promptID), inspection] },
    async () => true,
    async function* (sessionID, before) {
      expect({ sessionID, before }).toEqual({ sessionID: input.sessionID, before: input.promptID })
      yield [{ type: "assistant", id: "intervening" }]
      yield [ambiguousSave("save")]
      throw new Error("The confirmed inspection needs no older history")
    },
  )

  const report = Schema.decodeUnknownSync(Report)(await run(input))
  expect(report.facts).toEqual([{
    evidence: saved,
    source: { operationId: "save-1", ...ref("inspection", "inspection-tool") },
    saveConfirmedLater: true,
  }])
})

test("a late Save receipt resolves the original and does not count an ambiguous replay as another attempt", () => {
  const admission = { ...order, startSequence: 5 }
  const inspect = (id: string, operationId: string, window: typeof admission) =>
    step(id, operationId, saved, { ...window, confirmedSequence: 12 }, "inspection")
  const history = [
    user("prompt"),
    ambiguousSave("save"),
    ambiguousSave("retry", false),
    inspect("other-operation", "foreign-save", admission),
    inspect("other-runtime", "save-1", { ...admission, runtimeId: "c58fbbe2-0983-44dc-ba70-abfcd876c880" }),
    inspect("other-document", "save-1", { ...admission, documentId: "foreign" }),
    inspect("other-admission", "save-1", { ...admission, startSequence: 6 }),
  ]
  const unverified = appVerifiedSummary(history, "prompt")
  expect(unverified.facts).toEqual([])
  expect(unverified.notVerified.filter(({ status }) => status === "unconfirmed")).toEqual([
    unconfirmed("noSaveReceipt", ref("save", "save-tool")),
    unconfirmed("noSavedFileReadReceipt", ref("save", "save-tool")),
  ])

  const savedAndRead = [saved, fileFound, savedFileRead]
  const window = { ...admission, confirmedSequence: 12 }
  const inspection = step("inspection", "save-1", savedAndRead, window, "inspection")
  const replay = step("replay", "save-1", savedAndRead, window, "replay")
  for (const confirmation of [inspection, replay]) {
    const verified = appVerifiedSummary([...history, confirmation], "prompt")
    expect(verified.facts.map(({ evidence, source }) => [evidence, source.toolCallID])).toEqual(
      [saved, fileFound].map((evidence) => [evidence, confirmation.id + "-tool"]),
    )
    expect(verified.notVerified.some(({ reason }) => reason === "noSaveReceipt")).toBe(false)
    expect(verified.notVerified.some(({ reason }) => reason === "noSavedFileReadReceipt")).toBe(false)
  }
  const confirmed = step("save", "save-1", saved, { ...admission, confirmedSequence: 12 })
  expect(appVerifiedSummary([user("prompt"), confirmed, user("next"), replay], "next").notVerified)
    .toContainEqual(notRequested("noSaveReceipt"))
  expect(appVerifiedSummary([user("prompt"), replay, ambiguousSave("save")], "prompt").facts)
    .toEqual(appVerifiedSummary([user("prompt"), ambiguousSave("save"), replay], "prompt").facts)
  const legacy = step("old-format", "save-1", saved, { ...admission, confirmedSequence: 12 }, "unmarked")
  expect(appVerifiedSummary([user("next"), legacy], "next").facts).toEqual([])
})

test("a variables-only reread does not ask for table evidence; a table reread still does", () => {
  const read = (id: string, tableRead: boolean, status: string) => ({
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: `${id}-tool`,
        name: "loginom_dock_node_read",
        state: {
          status,
          input: { source_operation_id: "previous-node" },
          metadata: {
            generation: 4,
            loginom: {
              v: 1,
              operationId: id,
              state: "settled",
              verificationRequest: { kind: "node", execute: false, tableRead },
            },
          },
        },
      },
    ],
  })
  const variables = read("variable-snapshot", false, "completed")
  expect(appVerifiedSummary([user("prompt"), variables], "prompt").notVerified).toContainEqual(
    notRequested("noTableReadReceipt"),
  )
  const result = appVerifiedSummary([user("prompt"), variables, read("table", true, "error")], "prompt")
  expect(result.notVerified.filter(({ status }) => status === "unconfirmed")).toEqual([
    unconfirmed("noTableReadReceipt", ref("table", "table-tool")),
  ])
})

test("a retry of an ambiguous Save refused before Runtime is the original attempt, not another one", () => {
  const admission = { ...order, startSequence: 5 }
  const call = (id: string, metadata: Record<string, unknown>, operationId: string | undefined = "save-1") => ({
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: id + "-tool",
        name: "loginom_dock_action_run",
        state: {
          status: "error",
          input: { action_key: "package.save_checkpoint", operation_id: operationId },
          metadata: { generation: 4, loginom: { v: 1, operationId: "save-1", state: "settled", ...metadata } },
        },
      },
    ],
  })
  const original = call("save", {
    status: "AMBIGUOUS",
    kind: "save",
    verificationRequest: { kind: "save", original: true, ...admission },
  })
  // The managed step guard refuses any later Save with only the unresolved Save's step facts.
  const guard = {
    step: { outcome: "check_required", retryAvailable: false, reason: "unknown_write", persistence: "unknown", save: null },
  }
  const inspection = step("inspection", "save-1", saved, { ...admission, confirmedSequence: 12 }, "inspection")
  for (const refused of [call("retry", guard), call("another", guard, "save-2"), call("unnamed", guard, undefined)]) {
    const verified = appVerifiedSummary([user("prompt"), original, refused, inspection], "prompt")
    expect(verified.facts.map(({ evidence }) => evidence)).toEqual([saved])
    expect(verified.notVerified.some(({ reason }) => reason === "noSaveReceipt")).toBe(false)
    expect(
      appVerifiedSummary([user("prompt"), original, refused], "prompt").notVerified.filter(
        ({ reason }) => reason === "noSaveReceipt",
      ),
    ).toEqual([unconfirmed("noSaveReceipt", ref("save", "save-tool"))])
  }
})

test("a stopped step that was recovered or done again leaves no unconfirmed gap", () => {
  const node = { guid: "{5a0d9f6e-2f6e-4f0a-9d8b-0a3c1f2b4d11}", label: "Продажи", type: "imports.text" }
  const call = (id: string, name: string, status: string, input: object, loginom: object) => ({
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: id + "-tool",
        name,
        state: { status, input, metadata: { generation: 4, loginom: { v: 1, attempt: 1, ...loginom } } },
      },
    ],
  })
  const apply = call("apply", "loginom_dock_node_apply", "completed", { finish: "execute", target: { type: "imports.text" } },
    { operationId: "X-import", state: "running", node })
  const stopped = call("wait", "loginom_dock_node_wait", "error", { operation_id: "X-import" },
    { operationId: "X-import", state: "settled", status: "AMBIGUOUS", node })
  const recovered = call("recover", "loginom_dock_operation_recover", "completed",
    { operation_id: "X-import", strategy: "abandon_operation" },
    { operationId: "X-import", state: "settled", status: "SUCCEEDED" })
  const again = call("again", "loginom_dock_node_apply", "completed", { finish: "done", target: { type: "imports.text" }, read: { ports: [] } },
    { operationId: "X-import-configure", state: "settled", status: "SUCCEEDED", node })
  const unconfirmedGaps = (...later: ReturnType<typeof call>[]) =>
    appVerifiedSummary([user("prompt"), apply, stopped, ...later], "prompt").notVerified.filter(
      (gap) => gap.status === "unconfirmed",
    )

  expect(unconfirmedGaps(recovered)).toEqual([])
  expect(unconfirmedGaps(again)).toEqual([])
  expect(unconfirmedGaps()).toEqual([
    unconfirmed("noExecutionReceipt", ref("apply", "apply-tool")),
    unconfirmed("noTableReadReceipt", ref("apply", "apply-tool")),
  ])
})

test("an attempt that was refused before anything started leaves no gap; other failures keep theirs", () => {
  const call = (id: string, name: string, status: string, operationId: string, loginom: object) => ({
    type: "assistant",
    id,
    content: [
      {
        type: "tool" as const,
        id: id + "-tool",
        name,
        state: {
          status,
          input: { operation_id: operationId, finish: "execute", target: { type: "transform.calculator" } },
          metadata: { generation: 4, loginom: { v: 1, operationId, attempt: 1, ...loginom } },
        },
      },
    ],
  })
  const step = (outcome: string) => ({ outcome, retryAvailable: true, persistence: "step_unsaved", save: null })
  const read = { kind: "tableRead", port: 0, portGuid: "port", rowsRead: 2, rowCount: 2 } satisfies Evidence
  const done = call("done", "loginom_dock_node_apply", "completed", "label-exact", {
    state: "settled",
    status: "SUCCEEDED",
    evidence: [executed, read],
  })
  const gaps = (end: object) => {
    const running = call("apply", "loginom_dock_node_apply", "completed", "label", { state: "running" })
    const wait = call("wait", "loginom_dock_node_wait", "error", "label", { state: "settled", ...end })

    return appVerifiedSummary([user("prompt"), running, wait, done], "prompt").notVerified.filter(
      (gap) => gap.status === "unconfirmed",
    )
  }
  const kept = [
    unconfirmed("noExecutionReceipt", ref("apply", "apply-tool")),
    unconfirmed("noTableReadReceipt", ref("apply", "apply-tool")),
  ]

  expect(gaps({ status: "NOT_APPLIED", node: null, execution: null, step: step("not_applied") })).toEqual([])
  expect(gaps({ status: "AMBIGUOUS", step: step("check_required") })).toEqual(kept)
  expect(gaps({ status: "FAILED", step: step("not_applied") })).toEqual(kept)
  expect(gaps({ status: "NOT_APPLIED", step: step("check_required") })).toEqual(kept)
})

import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { OpenCode, type EventSubscribeOutput, type SessionMessageAssistantTool } from "@opencode/client/promise"
import { Tool } from "@opencode/schema/tool"
import { dockToolResult } from "../../../loginom-agent/src/dock"
import { actionReply } from "../../../loginom-runtime/client/lib/action-reply.mjs"
import { dispatchNodeApi } from "../../../loginom-runtime/client/lib/node-api.mjs"
import { createNodeOperationRunner } from "../../../loginom-runtime/client/lib/node-operation-runner.mjs"
import { nodeResultReply } from "../../../loginom-runtime/client/lib/node-result-reply.mjs"
import { compactActionResult, loginomSaveMetadata } from "../../../loginom-runtime/client/lib/user-results.mjs"
import { linkPage, savePackage } from "../../../loginom-runtime/client/test/support/executor-fixture.mjs"
import { finishBrowserRecoveryAndRead } from "../../../loginom-runtime/client/test/support/browser-recovery-executor-fixture.mjs"
import { fixture as artifactDeliveryFixture } from "../../../loginom-runtime/client/test/support/artifact-delivery-fixture.mjs"
import {
  node,
  stoppedFinishWithEditedDraft,
  stoppedFinishWithRelease,
  workflow,
} from "../../../loginom-runtime/client/test/support/node-pending-release-fixture.mjs"
import { runNonInteractivePrompt } from "../../src/run/noninteractive"
import { RunProduct } from "../../src/run/product"
import { Standalone } from "../../src/standalone"

// Loginom AI Agent (B2.7a4): the product's `run` by its recorded tool calls. The cases of 0.4
// `test/cli/run-outcome.test.ts` (`a080f7725c:packages/opencode`) with OpenCode 2's `read` (`path`, no error past the end
// of a file), the exit codes of design §10 and the flags the product CLI keeps for `evals` and `run-check.py`.

type Part = Parameters<ReturnType<typeof RunProduct.outcome>["observe"]>[0]

function part(tool: string, input: Record<string, unknown>, failed: boolean, error = "failed"): Part {
  return {
    id: "part",
    sessionID: "session",
    tool,
    state: failed ? { status: "error", input, error } : { status: "completed", input, metadata: {} },
  }
}

function missing(path: string, input: Record<string, unknown> = {}) {
  return part("read", { path, ...input }, true, `File not found: ${path}`)
}

function completed(tool: string, input: Record<string, unknown>, metadata: Record<string, unknown>): Part {
  return { id: "part", sessionID: "session", tool, state: { status: "completed", input, metadata } }
}

function dockReceipt(tool: string, input: Record<string, unknown>, receipt: Record<string, unknown>) {
  return {
    id: tool,
    sessionID: "session",
    tool,
    state: { status: "completed" as const, input, content: [{ type: "text" as const, text: JSON.stringify(receipt) }] },
  }
}

async function observeDockReply(
  outcome: ReturnType<typeof RunProduct.outcome>,
  tool: string,
  input: Record<string, unknown>,
  reply: Parameters<typeof dockToolResult>[0],
) {
  const result = await dockToolResult(reply, 1).catch((cause: unknown) => {
    if (cause instanceof Tool.Error) return cause
    throw cause
  })
  const part = { id: tool, sessionID: "session", tool: `loginom_${tool}` }
  if (result instanceof Tool.Error) {
    outcome.observe({ ...part, state: { status: "error", input, error: result.message, metadata: result.metadata } })
    return
  }
  outcome.observe({ ...part, state: { status: "completed", input, metadata: result.metadata } })
}

describe("tool outcome", () => {
  test("a successful unrelated call cannot erase an unresolved failure", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("apply", { operation_id: "one", value: 1 }, true))
    outcome.observe(part("read", { operation_id: "one", value: 1 }, false))
    outcome.observe(part("apply", { operation_id: "two", value: 1 }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("apply", { operation_id: "one", value: 1 }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("exact argument retry ignores object key order but preserves array order", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("lookup", { b: { z: 1, a: 2 }, a: [1, 2] }, true))
    outcome.observe(part("lookup", { a: [2, 1], b: { a: 2, z: 1 } }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("lookup", { a: [1, 2], b: { a: 2, z: 1 } }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("a look into a data file that the product sent back to the model is no failure of the run", () => {
    const outcome = RunProduct.outcome()
    const state = { status: "error" as const, input: { command: "head sales.csv" }, error: "Команда не запущена" }
    outcome.observe({ id: "back", sessionID: "session", tool: "shell", state: { ...state, metadata: { loginomDataCommand: true } } })
    expect(outcome.verdict(undefined)).toEqual({ errors: [], exit: 0 })
    outcome.observe({ id: "failed", sessionID: "session", tool: "shell", state: { ...state, metadata: {} } })
    expect(outcome.failed()).toBe(true)
  })

  test.each(["permission.rejected", undefined])("a successful read cannot clear a permission denial: %s", (type) => {
    const outcome = RunProduct.outcome()
    const failure = missing("/data/poitns.csv")
    if (failure.state.status !== "error") throw Error("invalid fixture")
    failure.state.type = type
    if (!type) failure.state.metadata = { permissionDenied: true }
    outcome.observe(failure)
    outcome.observe(part("read", { path: "/data/points.csv" }, false))
    expect(outcome.failed()).toBe(true)
    expect(outcome.verdict(undefined).errors[0]?.type).toBe("CLI_PERMISSION_REJECTED")
  })

  test.each(["/data/poitns.csv", "/data/poins.csv", "/data/POINTS.csv", "/data/orders.csv"])(
    "a successful read repairs the missing filename %s",
    (path) => {
      const outcome = RunProduct.outcome()
      outcome.observe(missing(path))
      expect(outcome.failed()).toBe(true)
      outcome.observe(part("read", { path: "/data/points.csv" }, false))
      expect(outcome.failed()).toBe(false)
    },
  )

  test("a successful read repairs only the latest matching missing file", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/orders.csv"))
    outcome.observe(missing("/data/customers.csv"))
    outcome.observe(part("read", { path: "/data/products.csv" }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("read", { path: "/data/orders.csv" }, true))
    outcome.observe(part("read", { path: "/data/orders.csv" }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("an exact read retry preserves other missing files", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/orders.csv"))
    outcome.observe(missing("/data/customers.csv"))
    outcome.observe(part("read", { path: "/data/orders.csv" }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("read", { path: "/data/customers.csv" }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("a repeated missing read becomes the latest matching failure", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/orders.csv"))
    outcome.observe(missing("/data/customers.csv"))
    outcome.observe(missing("/data/orders.csv"))
    outcome.observe(part("read", { path: "/data/products.csv" }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("read", { path: "/data/customers.csv" }, true))
    outcome.observe(part("read", { path: "/data/customers.csv" }, false))
    expect(outcome.failed()).toBe(false)
  })

  test.each([{ path: "/other/points.csv" }, { path: "/data/points.txt" }, { path: "/data/points.csv", offset: 20 }])(
    "an unrelated read does not repair a missing read: %j",
    (input) => {
      const outcome = RunProduct.outcome()
      outcome.observe(missing("/data/poitns.csv"))
      outcome.observe(part("read", input, false))
      expect(outcome.failed()).toBe(true)
    },
  )

  test("only a successful read can repair the missing read", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/poitns.csv"))
    outcome.observe(part("glob", { path: "/data/points.csv" }, false))
    outcome.observe(missing("/data/points.csv"))
    expect(outcome.failed()).toBe(true)
    outcome.observe(completed("read", { path: "/data/points.csv" }, { isError: true }))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("read", { path: "/data/points.csv" }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("read", { path: "/data/poitns.csv" }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("a corrected read preserves other unresolved failures", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/poitns.csv"))
    outcome.observe(missing("/other/orders.csv"))
    outcome.observe(part("read", { path: "/data/points.csv" }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("read", { path: "/other/orders.csv" }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("a missing read without a successful read remains unresolved", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/poitns.csv"))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("glob", { pattern: "*.csv" }, false))
    expect(outcome.failed()).toBe(true)
  })

  test("a corrected path cannot repair a different read error", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("read", { path: "/data/poitns.csv" }, true))
    outcome.observe(part("read", { path: "/data/points.csv" }, false))
    expect(outcome.failed()).toBe(true)
  })

  test("a pending or running corrected read cannot repair a failure", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/poitns.csv"))
    outcome.observe({
      id: "part",
      sessionID: "session",
      tool: "read",
      state: { status: "running", input: { path: "/data/points.csv" } },
    })
    expect(outcome.failed()).toBe(true)
  })

  test("a corrected read in another session cannot repair a failure", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(missing("/data/poitns.csv"))
    outcome.observe({ ...part("read", { path: "/data/points.csv" }, false), sessionID: "other-session" })
    expect(outcome.failed()).toBe(true)
  })

  test("invalid and MCP error markers cannot be mistaken for completed success", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(completed("probe", {}, { isError: true }))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("probe", {}, false))
    expect(outcome.failed()).toBe(false)
    outcome.observe(part("invalid", { tool: "unknown", error: "not available" }, false))
    outcome.observe(part("probe", {}, false))
    expect(outcome.failed()).toBe(true)
  })

  test("an arbitrary MCP operation_id does not imply the Loginom operation contract", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("generic_mcp", { operation_id: "one", value: 1 }, true))
    outcome.observe(part("generic_mcp", { operation_id: "one", value: 2 }, false))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("generic_mcp", { value: 1, operation_id: "one" }, false))
    expect(outcome.failed()).toBe(false)
  })

  test("a Loginom tool error does not fail the run", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_dock_artifact_deliver", { operation_id: "deliver" }, true))
    expect(outcome.failed()).toBe(false)
    outcome.observe(part("shell", { command: "ls" }, true))
    expect(outcome.failed()).toBe(true)
    outcome.observe(part("invalid", { tool: "loginom_missing", error: "not available" }, false))
    expect(outcome.failed()).toBe(true)
  })

  test("a running Loginom retry does not fail the run", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_apply", { operation_id: "one" }, true))
    outcome.observe(completed("loginom_apply", { operation_id: "one" }, { loginomPending: true }))
    expect(outcome.failed()).toBe(false)
  })

  // OpenCode 2 offers `question` to a run; the run cancels it with a request to go on (`noninteractive.ts`).
  test("a question the run cancelled does not fail it", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(
      part(
        "question",
        { questions: [{ question: "Какой файл?", header: "Файл", options: [] }] },
        true,
        "This non-interactive run cannot ask the user questions, so the question was cancelled. Continue without an answer; make reasonable assumptions and state them.",
      ),
    )
    expect(outcome.verdict(undefined)).toEqual({ errors: [], exit: 0 })
  })

  // 0.4 `standalone-preflight` «lazy scenario preparation…» and «a real Help refusal…» by the calls they record: a Help
  // refusal is not a connection failure, an unresolved scenario preparation is.
  test("only unresolved scenario connection admission preserves the lazy preflight failure", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_read", { uris: "help://component" }, true, "LOGINOM_CONNECTION_NOT_READY"))
    expect(outcome.connectionFailure()).toBeUndefined()
    expect(outcome.verdict(undefined)).toEqual({ errors: [], exit: 0 })

    outcome.observe(part("loginom_dock_prepare", {}, true, "LOGINOM_CONFIG_REQUIRED"))
    expect(outcome.connectionFailure()).toBe("LOGINOM_CONFIG_REQUIRED")
    outcome.observe(part("loginom_dock_diagnostics", {}, false))
    expect(outcome.connectionFailure()).toBe("LOGINOM_CONFIG_REQUIRED")
    outcome.observe(completed("loginom_dock_prepare", {}, { loginomPending: true }))
    expect(outcome.verdict(undefined)).toEqual({ errors: [RunProduct.code("LOGINOM_CONFIG_REQUIRED")], exit: 2 })
    outcome.observe(part("loginom_dock_prepare", {}, false))
    expect(outcome.connectionFailure()).toBeUndefined()
    expect(outcome.failed()).toBe(false)
  })

  test.each([
    "LOGINOM_CONNECTION_NOT_READY",
    "LOGINOM_LOGIN_REJECTED",
    "LOGINOM_ACCOUNT_MISMATCH",
    "LOGINOM_LOGIN_UNAVAILABLE",
    "LOGINOM_BROWSER_START_FAILED",
  ])("lazy browser admission keeps the connection failure contract: %s", (failure) => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_dock_prepare", {}, true, failure))
    expect(outcome.verdict(undefined)).toEqual({ errors: [RunProduct.code("LOGINOM_CONNECTION_NOT_READY")], exit: 1 })
    outcome.observe(part("loginom_dock_prepare", {}, false))
    expect(outcome.connectionFailure()).toBeUndefined()
  })

  test.each([
    ["LOGINOM_CONFIG_REQUIRED", "LOGINOM_CONFIG_REQUIRED", 2],
    ["LOGINOM_LOGIN_REJECTED", "LOGINOM_CONNECTION_NOT_READY", 1],
  ] as const)("the words the model reads after %s do not change the exit", (failure, reported, exit) => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_dock_prepare", {}, true, `${failure}: {"reason":"Причина. Что делать."}`))
    expect(outcome.verdict(undefined)).toEqual({ errors: [RunProduct.code(reported)], exit })
  })
})

describe("final state", () => {
  test("a run without failures ends with no error and exit code 0", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("read", { path: "/data/points.csv" }, false))
    expect(outcome.verdict(undefined)).toEqual({ errors: [], exit: 0 })
  })

  test("a declined permission comes first, then the session's failure; the code is 1", () => {
    const outcome = RunProduct.outcome()
    outcome.reject()
    outcome.observe(part("shell", { command: "false" }, true))
    const failure = { type: "provider.transport", message: "reset" }
    expect(outcome.verdict(failure)).toEqual({ errors: [RunProduct.code("CLI_PERMISSION_REJECTED"), failure], exit: 1 })
  })

  test("a tool failure the run did not correct is reported only without another error", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("shell", { command: "false" }, true))
    expect(outcome.verdict(undefined)).toEqual({ errors: [RunProduct.code("CLI_TOOL_FAILED")], exit: 1 })
    const failure = { type: "unknown", message: "Session failed" }
    expect(outcome.verdict(failure)).toEqual({ errors: [failure], exit: 1 })
  })

  test.each(["LOGINOM_CALL_UNCERTAIN", 'LOGINOM_RECOVERY_REQUIRED: {"operation_id":"one"}'])(
    "a Loginom call that needs recovery gives exit code 4 whatever else failed: %s",
    (error) => {
      const outcome = RunProduct.outcome()
      outcome.observe(part("shell", { command: "false" }, true))
      outcome.observe(part("loginom_dock_node_apply", { operation_id: "one" }, true, error))
      expect(outcome.verdict(undefined, true)).toEqual({
        errors: [RunProduct.code("CLI_TOOL_FAILED"), RunProduct.code("LOGINOM_RECOVERY_REQUIRED")],
        exit: 4,
      })
      expect(outcome.cancelled()).toEqual([
        RunProduct.code("LOGINOM_RECOVERY_REQUIRED"),
        RunProduct.code("CLI_CANCELLED"),
      ])
    },
  )

  test.each([
    { scenario: "the same upload settles", receiptId: "upload-modes", exit: 0 },
    { scenario: "the upload stays open", receiptId: undefined, exit: 4 },
    { scenario: "another upload settles", receiptId: "other-upload", exit: 4 },
  ])("LAB-3753 replay: $scenario", ({ receiptId, exit }) => {
    const outcome = RunProduct.outcome()
    const upload = { operation_id: "upload-modes" }
    // Relevant tool results from partition-random attempt 1, model.stdout lines 14, 17, 20, 24 and 130.
    outcome.observe(part("loginom_dock_artifact_deliver", upload, true, "ARTIFACT_DELIVERY_INCOMPLETE"))
    outcome.observe(part("loginom_dock_artifact_delivery_resume", upload, true, "LOGINOM_CALL_UNCERTAIN"))
    outcome.observe(
      part(
        "loginom_dock_artifact_delivery_status",
        upload,
        true,
        JSON.stringify({ ...upload, state: "running", status: "NOT_APPLIED", cleanup_complete: true }),
      ),
    )
    expect(outcome.verdict(undefined, true).exit).toBe(4)

    if (receiptId)
      outcome.observe(
        dockReceipt(
          "loginom_dock_artifact_delivery_status",
          { operation_id: receiptId },
          {
            result_version: "user-v1",
            operation_id: receiptId,
            state: "settled",
            status: "SUCCEEDED",
            cleanup_complete: true,
          },
        ),
      )
    const save = { operation_id: "save-final", action_key: "package.save_checkpoint" }
    outcome.observe(
      dockReceipt("loginom_dock_action_run", save, {
        ...save,
        status: "SUCCEEDED",
        phase: "verified",
        cleanup_complete: true,
        output: { save_completed: true },
      }),
    )

    // This is the verdict printed at model.stdout:139 in the original run.
    expect(outcome.verdict(undefined, receiptId !== "upload-modes")).toEqual({
      exit,
      errors: exit === 4 ? [RunProduct.code("LOGINOM_RECOVERY_REQUIRED")] : [],
    })
  })

  test("LAB-3846 review: a later unsettled node still requires recovery after the upload settles", async () => {
    const outcome = RunProduct.outcome()
    const upload = { operation_id: "upload-modes" }
    outcome.observe(part("loginom_dock_artifact_delivery_resume", upload, true, "LOGINOM_CALL_UNCERTAIN"))
    outcome.observe(
      dockReceipt("loginom_dock_artifact_delivery_status", upload, {
        ...upload,
        state: "settled",
        status: "SUCCEEDED",
        cleanup_complete: true,
      }),
    )
    expect(outcome.verdict(undefined).exit).toBe(0)

    const input = { operation_id: "configure-node" }
    const nodes = createNodeOperationRunner({
      validate: () => 1,
      progress: () => undefined,
      admitResume: () => {},
      run: async () => ({
        status: "AMBIGUOUS",
        effect_possible: true,
        cleanup_complete: false,
        error: { code: "NODE_APPLY_STOPPED", message: "Node cleanup was unconfirmed" },
      }),
    })
    nodes.start(input)
    const observeNodeWait = async (recoveryRequired: boolean) => {
      const receipt = await nodes.wait(input.operation_id)
      expect(receipt.state).toBe("settled")
      expect(nodes.unsettled).toBe(recoveryRequired)
      const options = { userProfile: true, tool: "dock_node_wait" }
      const failure = await dockToolResult(nodeResultReply(receipt, options), 1).catch((cause: unknown) => cause)
      if (!(failure instanceof Tool.Error)) throw new Error("Expected the Dock failure", { cause: failure })
      outcome.observe({
        id: "node-wait",
        sessionID: "session",
        tool: "loginom_dock_node_wait",
        state: { status: "error", input, error: failure.message, metadata: failure.metadata },
      })
    }

    await observeNodeWait(true)
    expect(outcome.verdict(undefined, nodes.unsettled)).toEqual({ errors: [RunProduct.code("LOGINOM_RECOVERY_REQUIRED")], exit: 4 })
    nodes.settle(input.operation_id, { status: "FAILED", effect_possible: true, cleanup_complete: true })
    await observeNodeWait(false)
    expect(outcome.verdict(undefined, nodes.unsettled)).toEqual({ errors: [], exit: 0 })
  })

  test.each([
    { cleanupComplete: true, exit: 0 },
    { cleanupComplete: false, exit: 4 },
  ])(
    "LAB-3846 review: upload confirmation with a manual-edit notice and cleanup_complete=$cleanupComplete",
    async ({ cleanupComplete, exit }) => {
      const outcome = RunProduct.outcome()
      const input = { operation_id: "upload-modes" }
      outcome.observe(part("loginom_dock_artifact_delivery_resume", input, true, "LOGINOM_CALL_UNCERTAIN"))
      const receipt = { ...input, state: "settled", status: "SUCCEEDED", cleanup_complete: cleanupComplete }
      const reply = await dockToolResult({ content: [{ type: "text", text: JSON.stringify(receipt) }] }, 1, {
        toolCallId: "upload-status",
        host: {
          manualEdits: { edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }], omitted: 0 },
        },
      })
      if (typeof reply.content !== "string") throw new Error("Expected the Dock text receipt")
      expect(reply.content).toStartWith("Учёл ваши правки в Loginom")
      outcome.observe({
        id: "status",
        sessionID: "session",
        tool: "loginom_dock_artifact_delivery_status",
        state: {
          status: "completed",
          input,
          metadata: reply.metadata,
        },
      })
      expect(outcome.verdict(undefined, !cleanupComplete)).toEqual({
        errors: cleanupComplete ? [] : [RunProduct.code("LOGINOM_RECOVERY_REQUIRED")],
        exit,
      })
    },
  )

  test.each([
    { scenario: "refused deletion reusing the stopped operation ID", kind: "delete", exit: 4 },
    { scenario: "refused deletion from a runtime without the rejection flag", kind: "legacy-delete", exit: 4 },
    { scenario: "proved release of the original operation", kind: "release", exit: 0 },
    { scenario: "release envelope referencing another original ID", kind: "wrong-id", exit: 4 },
    { scenario: "release envelope without confirmed cleanup", kind: "incomplete", exit: 4 },
  ])("LAB-3870 review: $scenario", async ({ kind, exit }) => {
    const f = await stoppedFinishWithRelease()
    const input = { operation_id: f.job.operation_id }
    const outcome = RunProduct.outcome()
    const wait = { userProfile: true, tool: "dock_node_wait" }
    await observeDockReply(outcome, wait.tool, input, nodeResultReply(f.job, wait))
    expect(outcome.verdict(undefined, true).exit).toBe(4)

    if (kind === "delete" || kind === "legacy-delete") {
      const deleteInput = { ...input, document_id: node.document_id, workflow_ref: workflow, node }
      const rejected = await dispatchNodeApi(f.runtime, "dock_node_delete", deleteInput)
      expect(rejected.outcome).toMatchObject({
        status: "NOT_APPLIED",
        cleanup_complete: true,
        error: { code: "NODE_OPERATION_RUNNING" },
      })
      expect(f.runtime.hasUnsettledWork()).toBe(true)
      const deletion = { userProfile: true, tool: "dock_node_delete" }
      const reply = nodeResultReply(rejected, deletion)
      if (kind === "legacy-delete") {
        const { request_rejected, ...legacy } = reply.structuredContent
        await observeDockReply(outcome, deletion.tool, deleteInput, {
          structuredContent: legacy,
          content: [{ type: "text", text: JSON.stringify(legacy) }],
        })
      } else {
        await observeDockReply(outcome, deletion.tool, deleteInput, reply)
      }
    } else {
      const recoveryID = "release-stopped"
      const released = kind === "release" ? f : await stoppedFinishWithRelease()
      const receipt = await released.recover(recoveryID)
      expect(receipt).toMatchObject({ phase: "resolved", output: { resolution: "released_after_proof" } })
      expect(released.runtime.hasUnsettledWork()).toBe(false)
      const compact = compactActionResult(receipt)
      if (kind === "wrong-id") compact.output.original_outcome.operation_id = "other-node"
      if (kind === "incomplete") compact.output.original_outcome.cleanup_complete = false
      await observeDockReply(
        outcome,
        "dock_operation_recover",
        { ...input, strategy: "abandon_operation", recovery_operation_id: recoveryID },
        actionReply(compact, { userProfile: true }),
      )
    }

    expect(outcome.verdict(undefined, f.runtime.hasUnsettledWork())).toEqual({
      errors: exit === 4 ? [RunProduct.code("LOGINOM_RECOVERY_REQUIRED")] : [],
      exit,
    })
  })

  test.each([
    { kind: "resolved", scenario: "inspection after manual closure", exit: 0 },
    { kind: "pending", scenario: "inspection while the wizard is open", exit: 4 },
    { kind: "wrong-id", scenario: "inspection with a different original ID", exit: 4 },
    { kind: "unconfirmed", scenario: "inspection without confirmed cleanup", exit: 4 },
    { kind: "incomplete", scenario: "inspection carrying an original outcome with incomplete cleanup", exit: 4 },
    { kind: "ambiguous", scenario: "inspection carrying an ambiguous original outcome", exit: 4 },
  ])("LAB-3882 review: $scenario", async ({ kind, exit }) => {
    const f = await stoppedFinishWithEditedDraft()
    const input = { operation_id: f.job.operation_id }
    const outcome = RunProduct.outcome()
    const wait = { userProfile: true, tool: "dock_node_wait" }
    await observeDockReply(outcome, wait.tool, input, nodeResultReply(f.job, wait))
    expect(outcome.verdict(undefined, true).exit).toBe(4)

    const inspected = kind === "resolved" || kind === "pending" ? f : await stoppedFinishWithEditedDraft()
    if (kind !== "pending") inspected.closeWizard()
    const receipt = await inspected.inspect()
    expect(inspected.runtime.hasUnsettledWork()).toBe(kind === "pending")
    expect(receipt.output.state).toBe(kind === "pending" ? "pending" : "resolved")
    const compact = compactActionResult(receipt)
    if (kind === "wrong-id") compact.output.outcome.operation_id = "other-node"
    if (kind === "unconfirmed") compact.output.cleanup_confirmed = false
    if (kind === "incomplete") compact.output.outcome.cleanup_complete = false
    if (kind === "ambiguous") compact.output.outcome.status = "AMBIGUOUS"
    await observeDockReply(outcome, "dock_operation_inspect", input, actionReply(compact, { userProfile: true }))

    expect(outcome.verdict(undefined, f.runtime.hasUnsettledWork())).toEqual({
      errors: exit === 4 ? [RunProduct.code("LOGINOM_RECOVERY_REQUIRED")] : [],
      exit,
    })
  })

  test.each([
    { scenario: "a lost Save reply opens a separate recovery", loseReply: true, exit: 4 },
    { scenario: "an acknowledged Save leaves the run successful", loseReply: false, exit: 0 },
  ])("LAB-3893 review: $scenario", async ({ loseReply, exit }) => {
    const outcome = RunProduct.outcome()
    const upload = { operation_id: "upload-modes" }
    outcome.observe(part("loginom_dock_artifact_delivery_resume", upload, true, "LOGINOM_CALL_UNCERTAIN"))
    expect(outcome.verdict(undefined, true).exit).toBe(4)
    outcome.observe(
      dockReceipt("loginom_dock_artifact_delivery_status", upload, {
        ...upload,
        state: "settled",
        status: "SUCCEEDED",
        cleanup_complete: true,
      }),
    )
    expect(outcome.verdict(undefined).exit).toBe(0)

    const page = linkPage()
    const path = "/user/data/packages/recovery-save.lgp"
    const save = { operation_id: "save-final", action_key: "package.save_checkpoint" }
    const checkpoint = await savePackage(page, path, save.operation_id, { loseReply })
    expect(page.storage.has(path)).toBe(true)
    expect(checkpoint.hasUnsettledWork()).toBe(loseReply)
    if (loseReply) {
      expect(checkpoint.outcome).toMatchObject({
        ...save,
        status: "AMBIGUOUS",
        effect_possible: true,
        error: { code: "BROWSER_CALL_UNCERTAIN" },
      })
    } else {
      expect(checkpoint.outcome.status).toBe("SUCCEEDED")
    }
    const reply = (receipt: Parameters<typeof compactActionResult>[0]) =>
      actionReply(compactActionResult(receipt), { userProfile: true })
    await observeDockReply(outcome, "dock_action_run", save, reply(checkpoint.outcome))
    expect(outcome.verdict(undefined, checkpoint.hasUnsettledWork())).toEqual({
      errors: loseReply ? [RunProduct.code("LOGINOM_RECOVERY_REQUIRED")] : [],
      exit,
    })

    if (loseReply) {
      const inspected = await checkpoint.inspect()
      expect(checkpoint.hasUnsettledWork()).toBe(false)
      expect(inspected.output).toMatchObject({ state: "resolved", cleanup_confirmed: true })
      await observeDockReply(outcome, "dock_operation_inspect", { operation_id: save.operation_id }, reply(inspected))
      expect(outcome.verdict(undefined)).toEqual({ errors: [], exit: 0 })
    }
  })

  test("another tool's recovery code is not a Loginom recovery", () => {
    const outcome = RunProduct.outcome()
    outcome.observe(part("webfetch", { url: "https://example.com" }, true, "LOGINOM_CALL_UNCERTAIN"))
    expect(outcome.verdict(undefined).exit).toBe(1)
    expect(outcome.cancelled()).toEqual([RunProduct.code("CLI_CANCELLED")])
  })

  test("errors carry 0.4's name, message and status code next to OpenCode 2's fields", () => {
    expect(RunProduct.error(RunProduct.code("CLI_TOOL_FAILED"))).toEqual({
      type: "CLI_TOOL_FAILED",
      message: "CLI_TOOL_FAILED",
      name: "CLI_TOOL_FAILED",
      data: { message: "CLI_TOOL_FAILED" },
    })
    expect(RunProduct.error({ type: "provider.rate-limit", message: "slow down", status: 429 })).toMatchObject({
      name: "APIError",
      data: { message: "slow down", statusCode: 429 },
    })
    expect(RunProduct.error({ type: "provider.auth", message: "bad key", status: 401 }).name).toBe("ProviderAuthError")
    expect(RunProduct.error({ type: "provider.no-route", message: "no model" }).name).toBe("ProviderModelNotFoundError")
    expect(RunProduct.error({ type: "unknown", message: "boom" })).toEqual({
      type: "unknown",
      message: "boom",
      name: "unknown",
      data: { message: "boom" },
    })
  })

  test("session.status is busy, a retry with its attempt, or idle", () => {
    expect(RunProduct.status({ type: "busy" })).toEqual({ status: { type: "busy" } })
    expect(
      RunProduct.status({
        type: "retry",
        attempt: 2,
        at: 1000,
        error: { type: "provider.rate-limit", message: "429" },
      }),
    ).toEqual({ status: { type: "retry", attempt: 2, message: "429", next: 1000 } })
  })
})

describe("flags of the product run", () => {
  test("headless flags are dropped before the CLI parses its arguments, and exclude each other", () => {
    expect(Standalone.forward(["run", "--headless", "--format", "json", "--", "--headless"], "/work", {})).toEqual({
      args: ["run", "--format", "json", "--", "--headless"],
      directory: undefined,
    })
    expect(Standalone.forward(["--no-headless", "/project"], "/work")).toEqual({ args: ["/project"] })
    expect(() => Standalone.forward(["run", "--headless", "--no-headless"], "/work", {})).toThrow(
      "CLI_ARGUMENT_INVALID",
    )
  })

  test("run --dir names the project directory against the current one", () => {
    expect(Standalone.forward(["run", "--dir", "project", "hello"], "/work", {})).toEqual({
      args: ["run", "hello"],
      directory: "/work/project",
    })
    expect(Standalone.forward(["run", "--dir=/abs", "hello"], "/work", {}).directory).toBe("/abs")
    expect(() => Standalone.forward(["run", "--dir"], "/work", {})).toThrow("CLI_ARGUMENT_INVALID")
  })

  test("run --variant joins --model; the default variant is the model's own", () => {
    expect(
      Standalone.forward(["run", "--model", "openai/gpt", "--variant", "medium", "--", "hi"], "/w", {}).args,
    ).toEqual(["run", "--model", "openai/gpt#medium", "--", "hi"])
    expect(Standalone.forward(["run", "--variant=low", "-m", "openai/gpt"], "/w", {}).args).toEqual([
      "run",
      "--model",
      "openai/gpt#low",
    ])
    expect(Standalone.forward(["run", "--model", "openai/gpt", "--variant", "default"], "/w", {}).args).toEqual([
      "run",
      "--model",
      "openai/gpt",
    ])
    expect(() => Standalone.forward(["run", "--variant", "low"], "/w", {})).toThrow("CLI_ARGUMENT_INVALID")
    expect(() => Standalone.forward(["run", "--model", "openai/gpt#high", "--variant", "low"], "/w", {})).toThrow(
      "CLI_ARGUMENT_INVALID",
    )
  })

  // B2.7a4b: the run's private server inherits the browser mode; another command, such as its `serve`, keeps both.
  test("run records its browser mode and run --command its skill; other commands leave them", () => {
    const env: NodeJS.ProcessEnv = {}
    expect(
      Standalone.forward(["run", "--headless", "--command", "loginom-automation", "--", "--command", "x"], "/w", env),
    ).toEqual({ args: ["run", "--", "--command", "x"], directory: undefined })
    expect(env).toEqual({ LOGINOM_AI_AGENT_HEADLESS: "1", LOGINOM_AI_AGENT_RUN_COMMAND: "loginom-automation", LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE: "1" })
    expect(Standalone.forward(["serve", "--stdio"], "/w", env).args).toEqual(["serve", "--stdio"])
    expect(env).toEqual({ LOGINOM_AI_AGENT_HEADLESS: "1", LOGINOM_AI_AGENT_RUN_COMMAND: "loginom-automation", LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE: "1" })
    expect(Standalone.forward(["run", "--no-headless", "--command=loginom-dashboard", "hi"], "/w", env).args).toEqual([
      "run",
      "hi",
    ])
    expect(env).toEqual({ LOGINOM_AI_AGENT_RUN_COMMAND: "loginom-dashboard", LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE: "1" })
    Standalone.forward(["run", "hi"], "/w", env)
    expect(env).toEqual({ LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE: "1" })
    expect(() => Standalone.forward(["run", "--command"], "/w", {})).toThrow("CLI_ARGUMENT_INVALID")
  })

  test("other commands keep their own flags", () => {
    expect(Standalone.forward(["session", "list", "--dir", "x"], "/w")).toEqual({
      args: ["session", "list", "--dir", "x"],
    })
  })
})

// A subagent's question is this run's too (0.4 followed the run's child sessions). Its tool calls are not in this
// stream, so the declined request itself fails the run. The server is replaced, as in `noninteractive.test.ts`.
describe("the run of the product", () => {
  afterEach(() => {
    mock.restore()
    delete process.env.LOGINOM_AI_AGENT_CLI_ROOT
    process.exitCode = 0
  })

  type ReplayTool = Pick<SessionMessageAssistantTool, "id" | "name"> & {
    state: Extract<SessionMessageAssistantTool["state"], { status: "completed" | "error" }>
  }

  type Source = "live events" | "stored messages"
  type DockCall = { name: string; input: ReplayTool["state"]["input"]; reply: Parameters<typeof dockToolResult>[0] }

  async function replayCalls(receipts: DockCall[]) {
    return Promise.all(
      receipts.map(async ({ name, input, reply }, index): Promise<ReplayTool> => {
        const result = await dockToolResult(reply, 1).catch((error: unknown) => {
          if (!(error instanceof Tool.Error)) throw error
          return error
        })
        const call = { id: String(index), name: `loginom_${name}` }
        const metadata = JSON.parse(JSON.stringify(result.metadata))
        if (result instanceof Tool.Error)
          return {
            ...call,
            state: { status: "error", input, metadata, error: { type: "unknown", message: result.message } },
          }
        if (typeof result.content !== "string") throw new Error("Expected a text receipt from Dock")
        return {
          ...call,
          state: { status: "completed", input, metadata, content: [{ type: "text", text: result.content }] },
        }
      }),
    )
  }

  async function replay(calls: ReplayTool[], source: Source, unsettledWork: boolean | null | "disconnected") {
    process.env.LOGINOM_AI_AGENT_CLI_ROOT = "/profile"
    const sdk = OpenCode.make({
      baseUrl: "https://opencode.test",
      fetch: Object.assign(
        async () => {
          throw new Error("Unexpected request from the offline CLI run")
        },
        { preconnect() {} },
      ),
    })
    const live = source === "live events"
    const prompted = Promise.withResolvers<string>()
    const consumed = Promise.withResolvers<void>()
    const sessionID = "ses_1"
    const assistantMessageID = "msg_reply"
    spyOn(sdk.rpc, "call").mockImplementation(async (request) => {
      expect(request).toMatchObject({ rpcID: "loginom.work", method: "recovery", input: { sessionID } })
      await consumed.promise
      if (unsettledWork === "disconnected") throw Error("Final recovery RPC disconnected")
      return { output: { unsettledWork } }
    })
    spyOn(sdk.event, "subscribe").mockImplementation(async function* ({ signal }: { signal?: AbortSignal } = {}) {
      yield { id: "evt_connected", type: "server.connected", data: {} }
      const inboxID = await prompted.promise
      let seq = 0
      const event = <V extends 1 | 2>(version: V) => ({
        id: `evt_${++seq}`,
        created: seq,
        durable: { aggregateID: sessionID, seq, version },
      })
      yield { ...event(1), type: "session.inbox.delivered", data: { sessionID, inboxID } }
      for (const { id, name, state } of live ? calls : []) {
        const data = { sessionID, assistantMessageID, id }
        yield { ...event(1), type: "session.tool.input.started", data: { ...data, name } }
        yield { ...event(1), type: "session.tool.called", data: { ...data, input: state.input, executed: true } }
        if (state.status === "error") {
          yield {
            ...event(2),
            type: "session.tool.failed",
            data: { ...data, error: state.error, metadata: state.metadata, executed: true },
          }
        } else {
          yield {
            ...event(2),
            type: "session.tool.success",
            data: { ...data, content: state.content, metadata: state.metadata, executed: true },
          }
        }
      }
      consumed.resolve()
      if (!signal?.aborted)
        await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }))
    } as typeof sdk.event.subscribe)
    spyOn(sdk.session, "prompt").mockImplementation(async ({ id }) => {
      if (!id) throw new Error("Expected the CLI to assign a prompt ID")
      prompted.resolve(id)
      return { id, time: { created: 1 } } as never
    })
    spyOn(sdk.experimental.session, "wait").mockImplementation(() => consumed.promise)
    spyOn(sdk.permission, "list").mockImplementation((async () => []) as never)
    spyOn(sdk.session.form, "list").mockImplementation((async () => []) as never)
    spyOn(sdk.experimental.job, "list").mockImplementation((async () => []) as never)
    spyOn(sdk.session.inbox, "list").mockImplementation((async () => []) as never)
    spyOn(sdk.session, "active").mockImplementation((async () => ({})) as never)
    spyOn(sdk.message, "list").mockImplementation(
      async () =>
        ({
          data: [
            { id: "msg_idle", type: "idle", outcome: "succeeded", time: { created: 5 } },
            ...(!live
              ? [
                  {
                    id: assistantMessageID,
                    type: "assistant",
                    time: { created: 2 },
                    content: calls.map((call) => ({ ...call, type: "tool", time: { created: 2 } })),
                  },
                ]
              : []),
            { id: await prompted.promise, type: "user", time: { created: 1 } },
          ],
          cursor: {},
        }) as never,
    )
    const stdout: string[] = []
    spyOn(process.stdout, "write").mockImplementation((chunk) => stdout.push(String(chunk)) > 0)
    process.exitCode = 0
    await runNonInteractivePrompt({
      client: sdk,
      sessionID,
      location: { directory: "/work" },
      message: "Save package",
      files: [],
      thinking: false,
      format: "json",
      auto: false,
      standalone: false,
      signal: new AbortController().signal,
      renderTool: async () => {},
      renderToolError: async () => {},
    })
    return { exit: process.exitCode, errors: stdout.map((line) => JSON.parse(line).error?.name).filter(Boolean) }
  }

  test.each(
    (["live events", "stored messages"] as const).flatMap((source) =>
      (["settled receipt", "settled only at Host", "still open"] as const).map((state) => ({ source, state })),
    ),
  )("LAB-3753 partition-random via $source ($state)", async ({ source, state }) => {
    const f = artifactDeliveryFixture(undefined)
    const inspect = f.runtime.inspect
    let replyLost = false
    f.runtime.inspect = async () => {
      if (f.calls.includes("verify") && !replyLost) {
        replyLost = true
        throw new Error("Inspection reply temporarily unavailable")
      }
      const result = await inspect()
      return {
        output: {
          ...result.output,
          operation_id: "delivery:upload",
          outcome: { ...result.output.outcome, operation_id: "delivery:upload" },
        },
      }
    }
    const delivered = await f.service.deliver({
      operation_id: "delivery",
      artifact_id: "artifact",
      upload_grant_id: "grant",
      budget_ms: 120000,
    })
    expect(delivered.outcome.status).toBe("AMBIGUOUS")
    expect(f.service.unsettled).toBe(true)
    if (state !== "still open") {
      const resumed = await f.service.resume({ operation_id: "delivery", resume_id: "verify-upload", budget_ms: 1000 })
      expect(resumed.outcome.status).toBe("SUCCEEDED")
    }
    expect(f.service.unsettled).toBe(state === "still open")

    // Relevant fields from LAB-3753 model.stdout lines 17, 24 and 130.
    const input = { operation_id: "upload-modes" }
    const tool = (id: string, name: string, receipt: object): ReplayTool => ({
      id,
      name,
      state: { status: "completed", input, content: [{ type: "text", text: JSON.stringify(receipt) }] },
    })
    const calls: ReplayTool[] = [
      {
        id: "resume",
        name: "loginom_dock_artifact_delivery_resume",
        state: { status: "error", input, error: { type: "unknown", message: "LOGINOM_CALL_UNCERTAIN" } },
      },
    ]
    if (state === "settled receipt")
      calls.push(
        tool("confirmed", "loginom_dock_artifact_delivery_status", {
          ...input,
          state: "settled",
          status: "SUCCEEDED",
          cleanup_complete: true,
        }),
        tool("save", "loginom_dock_action_run", {
          operation_id: "save-final",
          action_key: "package.save_checkpoint",
          status: "SUCCEEDED",
          output: { save_completed: true },
        }),
      )
    expect(await replay(calls, source, f.service.unsettled)).toEqual(
      state === "still open" ? { exit: 4, errors: ["LOGINOM_RECOVERY_REQUIRED"] } : { exit: 0, errors: [] },
    )
  })

  test("Host can report open recovery without any tool events", async () => {
    expect(await replay([], "live events", true)).toEqual({ exit: 4, errors: ["LOGINOM_RECOVERY_REQUIRED"] })
  })

  test.each([
    { source: "live events", projected: false },
    { source: "stored messages", projected: false },
    { source: "stored messages", projected: true },
  ] satisfies { source: Source; projected: boolean }[])(
    "an actual ambiguous Save receipt requires recovery after final RPC disconnect via $source (projected: $projected)",
    async ({ source, projected }) => {
      const page = linkPage()
      const path = "/user/data/packages/recovery-save.lgp"
      const operation_id = "save-lost"
      const checkpoint = await savePackage(page, path, operation_id, { loseReply: true })
      expect(page.storage.has(path)).toBe(true)
      expect(checkpoint.hasUnsettledWork()).toBe(true)
      expect(checkpoint.outcome).toMatchObject({ status: "AMBIGUOUS", effect_possible: true })
      const reply = actionReply(compactActionResult(checkpoint.outcome), { userProfile: true })
      const projection = {
        knownSecrets: [],
        verificationRequest: {
          kind: "save",
          original: true,
          runtimeId: "runtime",
          documentId: "document",
          startSequence: 1,
        },
      }
      const calls = await replayCalls([
        {
          name: "dock_action_run",
          input: { operation_id, action_key: "package.save_checkpoint" },
          reply: projected
            ? {
                content: [{ type: "text", text: "Save needs verification" }],
                isError: true,
                _meta: { loginom: loginomSaveMetadata(checkpoint.outcome, projection) },
              }
            : reply,
        },
      ])
      expect(await replay(calls, source, "disconnected")).toEqual({ exit: 4, errors: ["LOGINOM_RECOVERY_REQUIRED"] })
    },
  )

  test("invalid final Host status is reported separately from open recovery", async () => {
    expect(await replay([], "stored messages", null)).toEqual({ exit: 1, errors: ["LOGINOM_RUNTIME_UNAVAILABLE"] })
  })

  test("a null HTTP recovery reply preserves a known Loginom configuration failure", async () => {
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(null) })
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_dock_prepare", { intent: "existing_workflow" }, true, "LOGINOM_CONFIG_REQUIRED"))
    const input = {
      client: OpenCode.make({ baseUrl: server.url.href }),
      sessionID: "ses_1",
      location: { directory: "/work" },
      signal: new AbortController().signal,
    }
    expect(await RunProduct.finish(input, outcome, undefined)).toEqual({
      exit: 2,
      errors: [RunProduct.code("LOGINOM_CONFIG_REQUIRED")],
    })
  })

  test.each([
    { _tag: "RpcError", type: "rpc.method_not_found", message: "Recovery unavailable on this version" },
    { _tag: "RpcInternalError", type: "rpc.internal", message: "Host disconnected" },
  ])("final RPC failure $type preserves a known Loginom configuration failure", async (failure) => {
    const sdk = OpenCode.make({ baseUrl: "https://opencode.test" })
    spyOn(sdk.rpc, "call").mockRejectedValue(failure)
    const outcome = RunProduct.outcome()
    outcome.observe(part("loginom_dock_prepare", { intent: "existing_workflow" }, true, "LOGINOM_CONFIG_REQUIRED"))
    const input = {
      client: sdk,
      sessionID: "ses_1",
      location: { directory: "/work" },
      signal: new AbortController().signal,
    }
    expect(await RunProduct.finish(input, outcome, undefined)).toEqual({
      exit: 2,
      errors: [RunProduct.code("LOGINOM_CONFIG_REQUIRED")],
    })
  })

  test.each(
    (["live events", "stored messages"] as const).flatMap((source) =>
      (["package.save_checkpoint", "package.save_as"] as const).flatMap((actionKey) =>
        [false, true].map((closed) => ({ source, actionKey, closed })),
      ),
    ),
  )(
    "LAB-3897 $actionKey filename timeout via $source (dialog closed: $closed)",
    async ({ source, actionKey, closed }) => {
      const page = linkPage()
      const type = page.keyboard.type
      const deadlineAt = page.clock + 10000
      page.keyboard.type = async (value: string) => {
        await type(value)
        page.clock = deadlineAt
      }
      const path = "/user/data/packages/unsent.lgp"
      const save = { operation_id: "save-final", action_key: actionKey }
      const {
        outcome: receipt,
        hasUnsettledWork,
        inspect,
      } = await savePackage(page, path, save.operation_id, { actionKey, deadlineAt })
      expect(receipt).toMatchObject({
        ...save,
        status: "FAILED",
        effect_possible: false,
        cleanup_complete: false,
        output: { save_deadline: { last_stage: "stage_filename", dialog_state: { file_picker: true } } },
      })
      expect(page.storage.has(path)).toBe(false)
      expect(hasUnsettledWork()).toBe(true)
      const reply = (value: Parameters<typeof compactActionResult>[0]) =>
        actionReply(compactActionResult(value), { userProfile: true })
      const receipts: DockCall[] = [{ name: "dock_action_run", input: save, reply: reply(receipt) }]
      if (closed) {
        page.dialog = null
        const inspected = await inspect()
        expect(inspected.output).toMatchObject({ state: "resolved", cleanup_confirmed: true })
        receipts.push({
          name: "dock_operation_inspect",
          input: { operation_id: save.operation_id },
          reply: reply(inspected),
        })
      }

      const upload = { operation_id: "upload-modes" }
      const calls: ReplayTool[] = [
        {
          id: "resume",
          name: "loginom_dock_artifact_delivery_resume",
          state: {
            status: "error",
            input: upload,
            error: { type: "unknown", message: "LOGINOM_CALL_UNCERTAIN" },
          },
        },
        {
          id: "status",
          name: "loginom_dock_artifact_delivery_status",
          state: {
            status: "completed",
            input: upload,
            content: [
              {
                type: "text",
                text: JSON.stringify({ ...upload, state: "settled", status: "SUCCEEDED", cleanup_complete: true }),
              },
            ],
          },
        },
        ...(await replayCalls(receipts)),
      ]
      expect(await replay(calls, source, hasUnsettledWork())).toEqual(
        closed ? { exit: 0, errors: [] } : { exit: 4, errors: ["LOGINOM_RECOVERY_REQUIRED"] },
      )
    },
  )

  test.each(
    (["live events", "stored messages"] as const).flatMap((source) =>
      (["recover and inspect", "recover only", "inspect only", "release unobserved"] as const).map((proof) => ({
        source,
        proof,
      })),
    ),
  )("Save As after abandon via $source ($proof)", async ({ source, proof }) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw new Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const fixture = Bun.spawnSync([node, fileURLToPath(new URL("../fixture/abandoned-save-as.mjs", import.meta.url))])
    if (fixture.exitCode !== 0) throw new Error(`Save As fixture exited ${fixture.exitCode}: ${fixture.stderr}`)
    const {
      original,
      recover,
      inspect,
      saved,
      unsettledWork,
    }: Record<"original" | "recover" | "inspect" | "saved", DockCall> & { unsettledWork: boolean } = JSON.parse(
      fixture.stdout.toString(),
    )
    const receipts = [
      original,
      ...(proof === "recover and inspect" || proof === "recover only" ? [recover] : []),
      ...(proof === "recover and inspect" || proof === "inspect only" ? [inspect] : []),
      saved,
    ]
    const calls = await replayCalls(receipts)
    expect(await replay(calls, source, unsettledWork)).toEqual({ exit: 0, errors: [] })
  })

  test.each(["live events", "stored messages"] as const)("browser recovery finish and read via %s", async (source) => {
    const { receipts, unsettledWork } = await finishBrowserRecoveryAndRead()
    expect(await replay(await replayCalls(receipts), source, unsettledWork)).toEqual({ exit: 0, errors: [] })
  })

  test("a subagent's permission request the run declines ends it with CLI_PERMISSION_REJECTED", async () => {
    process.env.LOGINOM_AI_AGENT_CLI_ROOT = "/profile"
    const sdk = OpenCode.make({ baseUrl: "https://opencode.test" })
    spyOn(sdk.rpc, "call").mockResolvedValue({ output: { unsettledWork: false } })
    const values: EventSubscribeOutput[] = [{ id: "evt_connected", type: "server.connected", data: {} }]
    const settled = Promise.withResolvers<void>()
    const pushed = { wake: () => {} }
    const stream = (async function* () {
      while (true) {
        const value = values.shift()
        if (!value) {
          await new Promise<void>((resolve) => (pushed.wake = resolve))
          continue
        }
        if (value.type === "session.execution.succeeded") setTimeout(settled.resolve, 0)
        yield value
      }
    })()
    const replies: string[] = []
    spyOn(sdk.event, "subscribe").mockImplementation((() => stream) as typeof sdk.event.subscribe)
    spyOn(sdk.permission, "list").mockImplementation(() => Promise.resolve([]) as never)
    spyOn(sdk.session.form, "list").mockImplementation(() => Promise.resolve([]) as never)
    spyOn(sdk.permission, "reply").mockImplementation((request) => {
      replies.push(`${request.sessionID} ${request.decision}`)
      return Promise.resolve(undefined) as never
    })
    spyOn(sdk.session, "get").mockImplementation(
      ({ sessionID }) =>
        Promise.resolve({ id: sessionID, parentID: sessionID === "ses_child" ? "ses_1" : undefined }) as never,
    )
    spyOn(sdk.experimental.session, "wait").mockImplementation(() => settled.promise)
    spyOn(sdk.experimental.job, "list").mockImplementation((async () => []) as never)
    spyOn(sdk.session.inbox, "list").mockImplementation((async () => []) as never)
    spyOn(sdk.session, "active").mockImplementation((async () => ({})) as never)
    const prompted = { id: "msg_prompt" }
    spyOn(sdk.message, "list").mockImplementation(
      () =>
        Promise.resolve({
          data: [
            { id: "msg_idle", type: "idle", outcome: "succeeded", time: { created: 5 } },
            { id: prompted.id, type: "user", text: "hello", time: { created: 1 } },
          ],
          cursor: {},
        }) as never,
    )
    spyOn(sdk.session, "prompt").mockImplementation((request) => {
      prompted.id = request.id ?? prompted.id
      values.push(
        {
          id: "evt_delivered",
          created: 0,
          type: "session.inbox.delivered",
          durable: { aggregateID: "ses_1", seq: 0, version: 1 },
          data: { sessionID: "ses_1", inboxID: prompted.id },
        },
        {
          id: "evt_asked",
          created: 1,
          type: "permission.asked",
          data: { id: "per_1", sessionID: "ses_child", action: "edit", resources: ["a.txt"] },
        },
        {
          id: "evt_succeeded",
          created: 2,
          type: "session.execution.succeeded",
          durable: { aggregateID: "ses_1", seq: 1, version: 1 },
          data: { sessionID: "ses_1" },
        },
      )
      pushed.wake()
      return Promise.resolve({ id: prompted.id, sessionID: "ses_1", time: { created: 1 } }) as never
    })
    const stdout: string[] = []
    spyOn(process.stdout, "write").mockImplementation((chunk) => stdout.push(String(chunk)) > 0)
    spyOn(process.stderr, "write").mockImplementation(() => true)
    await runNonInteractivePrompt({
      client: sdk,
      sessionID: "ses_1",
      location: { directory: "/work" },
      message: "hello",
      files: [],
      thinking: false,
      format: "json",
      auto: false,
      standalone: false,
      signal: new AbortController().signal,
      renderTool: () => Promise.resolve(),
      renderToolError: () => Promise.resolve(),
    })
    const events = stdout
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const exit = process.exitCode
    mock.restore()
    expect(replies).toEqual(["ses_child reject"])
    expect(events.map((event) => event.status?.type ?? event.error?.name)).toEqual([
      "busy",
      "idle",
      "CLI_PERMISSION_REJECTED",
    ])
    expect(exit).toBe(1)
  })
})

// B2.7a4b: the checks 0.4 made before the model, which the run asks of its server's Host through the product plugin
// (`loginom.preflight`). The RPC is replaced; `cli-loginom.test.ts` asks the real Host.
describe("the checks of the product run before the model", () => {
  afterEach(() => {
    mock.restore()
    delete process.env.LOGINOM_AI_AGENT_RUN_COMMAND
    delete process.env.LOGINOM_AI_AGENT_STRICT_RECOVERY
    process.exitCode = 0
  })

  const checks = (sdk: ReturnType<typeof OpenCode.make>, signal = new AbortController().signal) =>
    RunProduct.preflight({ client: sdk, location: { directory: "/work" }, sessionID: "ses_1", format: "json", signal })

  function output() {
    const stdout: string[] = []
    const stderr: string[] = []
    spyOn(process.stdout, "write").mockImplementation((chunk) => stdout.push(String(chunk)) > 0)
    spyOn(process.stderr, "write").mockImplementation((chunk) => stderr.push(String(chunk)) > 0)
    return { stdout, stderr }
  }

  test("an ordinary run and another skill ask nothing, so they never wait for the Host", async () => {
    const sdk = OpenCode.make({ baseUrl: "https://opencode.test" })
    const call = spyOn(sdk.rpc, "call")
    expect(await checks(sdk)).toBe(true)
    process.env.LOGINOM_AI_AGENT_RUN_COMMAND = "loginom-dashboard"
    expect(await checks(sdk)).toBe(true)
    expect(call).not.toHaveBeenCalled()
  })

  test("the RPC is awaited while the Location's plugins load, and its code refuses the run as 0.4 did", async () => {
    process.env.LOGINOM_AI_AGENT_RUN_COMMAND = "loginom-automation"
    const sdk = OpenCode.make({ baseUrl: "https://opencode.test" })
    const inputs: unknown[] = []
    spyOn(sdk.rpc, "call").mockImplementation((input) => {
      inputs.push(input)
      if (inputs.length < 3)
        return Promise.reject({ _tag: "RpcError", type: "rpc.unavailable", message: "RPC is unavailable" })
      return Promise.resolve({ output: { code: "LOGINOM_CONFIG_REQUIRED" } }) as never
    })
    const written = output()
    const result = await checks(sdk)
    const exit = process.exitCode
    mock.restore()
    expect({ result, exit, stderr: written.stderr }).toEqual({
      result: false,
      exit: 2,
      stderr: ["LOGINOM_CONFIG_REQUIRED\n"],
    })
    expect(JSON.parse(written.stdout.join(""))).toMatchObject({
      type: "error",
      sessionID: "ses_1",
      error: { name: "LOGINOM_CONFIG_REQUIRED", data: { message: "LOGINOM_CONFIG_REQUIRED" } },
    })
    expect(inputs).toEqual(
      Array(3).fill({
        rpcID: "loginom.preflight",
        method: "check",
        input: { automation: true },
        location: { directory: "/work" },
      }),
    )
  })

  test("strict recovery asks without automation, and Ctrl+C while the Host answers cancels the run", async () => {
    process.env.LOGINOM_AI_AGENT_STRICT_RECOVERY = "1"
    const sdk = OpenCode.make({ baseUrl: "https://opencode.test" })
    const asked = Promise.withResolvers<unknown>()
    spyOn(sdk.rpc, "call").mockImplementation((input, options) => {
      asked.resolve(input)
      return new Promise((_, reject) =>
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true }),
      )
    })
    const written = output()
    const controller = new AbortController()
    const result = checks(sdk, controller.signal)
    const input = await asked.promise
    controller.abort()
    const refused = await result
    const exit = process.exitCode
    mock.restore()
    expect(input).toMatchObject({ input: { automation: false } })
    expect({ refused, exit, stderr: written.stderr }).toEqual({
      refused: false,
      exit: 130,
      stderr: ["CLI_CANCELLED\n"],
    })
    expect(JSON.parse(written.stdout.join(""))).toMatchObject({ type: "error", error: { name: "CLI_CANCELLED" } })
  })
})

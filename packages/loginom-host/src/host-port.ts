import { setTimeout as delay } from "node:timers/promises"
import { createHash, randomUUID } from "node:crypto"
import { Product } from "@loginom-ai-agent/product"
import type { createLoginomHost } from "./host"
import { packageUploadDestination, PackageUploadTarget, type InputFile } from "./inputs"
import type { FileReference } from "./file-reference"
import { hostException, hostFailure, uncertainCall } from "./errors"
import { runtimeCallTimeout, writeOutcomePrepareTimeout } from "../../loginom-runtime/src/call-timeout.mjs"
import { StepCheckRequest, StepFields, StepOperationId } from "./step-state"
import { stepWriteTool } from "../../loginom-runtime/client/lib/step-retry.mjs"
import { executedReadVerdict, isReadCall } from "../../loginom-runtime/client/lib/write-outcome.mjs"
import { HostTaskScope } from "./task-scope"
import { DashboardDelete, DashboardRead, DashboardPublish } from "./dashboard"
import { NodeOutputReceipt } from "./node-output"
import { ReadExports, runsChain } from "./node-read-exports"
import { PackageRecheck } from "./package-access"
import { CopyCompareRequest, CopyReply, CopyRequest, CopySaveCheck, CopyStatusRequest } from "./package-copy"
import { PackageInspectRequest } from "./package-inspect"
import { packageCopySaveKey } from "../../loginom-runtime/src/package-copy-source.mjs"
import { Option, Schema } from "effect"
import { prepareTool } from "../../loginom-runtime/client/lib/skill.mjs"
import { browserRecoveryToolName, isBrowserRecoveryTool, isRecoveryBrowserTool } from "../../loginom-runtime/client/lib/browser-recovery.mjs"
import { stepWriteVerdict, WriteIntent, type WriteRecord } from "./connection/write-outcomes"
import { graphSteps } from "./manual-edits"
import { DockReply, LoginomReceiptIdentity, loginomReceiptId, loginomResultState } from "./loginom-result"
import { Invocation } from "./step-progress"
import { writeOperationRef } from "./write-operation-ref"

const knowledgeTools = new Set(["find", "search", "read", "grep", "glob", "list", "tree"])
const BrowserReturn = Schema.Struct({
  structuredContent: Schema.Struct({
    phase: Schema.Literal("dock"),
    operation_id: StepOperationId,
    verification: Schema.Struct({
      status: Schema.Literals(["continuable", "completed"]),
      receipt_id: Schema.NonEmptyString,
    }),
  }),
})
const StepReply = Schema.Struct({ _meta: Schema.Struct({ loginomFields: StepFields }) })
const decodeReviewInspect = Schema.decodeUnknownOption(Schema.Struct({ operation_id: StepOperationId }), {
  onExcessProperty: "error",
})
const Admissions = Schema.Array(
  Schema.Struct({
    userMessage: HostTaskScope.Info.fields.taskMessageID,
    files: Schema.Array(Schema.Struct({ name: Schema.String, data: Schema.String })),
  }),
)
const PackageInput = Schema.Struct({
  admissionID: Schema.NonEmptyString,
  file: Schema.Struct({ name: Schema.String, data: Schema.String }),
  target: PackageUploadTarget,
})
const PackagePreview = Schema.Struct({ admissionID: Schema.NonEmptyString, name: Schema.NonEmptyString })
const ArtifactPreview = Schema.Struct({ artifactId: Schema.NonEmptyString, grantId: Schema.NonEmptyString })
const PackageAdmission = Schema.Tuple([
  Schema.Struct({
    artifact_id: Schema.NonEmptyString,
    upload: Schema.Struct({ grant_id: Schema.NonEmptyString, destination: Schema.NonEmptyString }),
  }),
])
const diagnosticTool = {
  name: "dock_diagnostics",
  description:
    "Inspect local Loginom connection and Help readiness without opening a browser or querying the Skills API.",
  inputSchema: {
    type: "object",
    properties: { checkConnections: { type: "boolean", default: true } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}

function catalogTools(input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    !("tools" in input) ||
    !Array.isArray(input.tools) ||
    !input.tools.every(
      (tool): tool is { name: string; inputSchema: { type: "object"; [key: string]: unknown } } =>
        tool &&
        typeof tool === "object" &&
        typeof tool.name === "string" &&
        tool.inputSchema &&
        typeof tool.inputSchema === "object" &&
        tool.inputSchema.type === "object",
    )
  )
    throw Error("LOGINOM_REPLY_INVALID")
  return input.tools
}

export type HostPort = {
  postMessage(value: unknown): void
  on(event: "message", listener: (event: { data: unknown }) => void): void
  on(event: "close", listener: () => void): void
  start(): void
}

export function chatId(session: string) {
  return createHash("sha256").update(session).digest("hex")
}

export function loginomHostPort(port: HostPort, service: Awaited<ReturnType<typeof createLoginomHost>>) {
  const owner = randomUUID()
  const graphStep = graphSteps()
  const runs = new Map<
    string,
    {
      chat: string
      sessionID: string
      lease?: NonNullable<ReturnType<typeof service.acquire>>
      calls: number
      dispatching: boolean
      released: boolean
      active: Set<string>
      scope?: HostTaskScope.Info
      pendingScope?: HostTaskScope.Info
      scopes: Promise<void>
      browserDispatching: boolean
      browserRuntime?: Awaited<ReturnType<typeof service.runtime>>
      applyingScope: boolean
      catalog: Set<string>
      admitted: Set<string>
      packagePreparation?: AbortController
      packageInspectController?: AbortController
      dashboardController?: AbortController
      cancelPackageCopy?: () => void
      // Operation of a browser recovery attempt that still holds the page.
      recovery?: string
      recoveryWrite?: string
    }
  >()
  const acquiring = new Map<string, string>()
  const state = { closed: false, stopping: undefined as Promise<void> | undefined }
  const pending = new Set<Promise<void>>()
  const lostStepReplies = new Map<string, { operationId: string; generation: number; journalIds: string[]; effect: "node" | "save" }>()
  async function abandon(run: NonNullable<ReturnType<typeof runs.get>>) {
    for (const id of run.active) await service.journal.settle(id, false)
    const retained = [...run.active].filter((id) => service.journal.pending().includes(id))
    run.active.clear()
    if (!retained.length || !run.lease) return
    run.lease.holdRecovery()
    service.recoveries.set(run.chat, run.lease)
  }
  async function release(id: string, run: NonNullable<ReturnType<typeof runs.get>>) {
    // A run that ends or is cancelled mid-recovery stops its attempt instead of
    // leaving the page leased until the budget expires (design §6).
    const generation = run.lease?.generation
    if (run.recovery && generation !== undefined && service.hasRuntime(generation, run.chat))
      await service
        .runtime(generation, run.chat, run.sessionID)
        .then((runtime) =>
          runtime.request(
            "call",
            {
              name: browserRecoveryToolName,
              arguments: {
                action: "stop",
                operation_id: run.recovery,
                reason: "The agent run ended during browser recovery.",
              },
            },
            runtimeCallTimeout(browserRecoveryToolName, undefined) + 15_000,
          ),
        )
        .catch(() => undefined)
    run.recovery = undefined
    await abandon(run)
    run.lease?.release()
    runs.delete(id)
  }
  function reply(value: { id: string; result?: unknown; error?: string; progress?: unknown }, generation?: number) {
    if (state.closed) return
    port.postMessage(generation === undefined ? value : { ...value, generation })
  }
  async function connectionLease(
    id: string,
    run: NonNullable<ReturnType<typeof runs.get>>,
    preparation?: { deadline: number; signal: AbortSignal; waited: boolean },
  ) {
    if (state.closed) throw new Error("LOGINOM_HOST_CLOSED")
    if (run.lease) return run.lease
    const status = await service.api.status()
    if (run.lease) return run.lease
    if (!status.generation) throw new Error("LOGINOM_CONFIG_REQUIRED")
    if (preparation && status.state === "starting") {
      // Reuse this generation's startup request; it spends the prepare budget.
      preparation.waited = true
      const remaining = preparation.deadline - Date.now()
      if (remaining <= 0) throw new Error("LOGINOM_CONNECTION_NOT_READY")
      const cancelled = () => state.closed || run.released || preparation.signal.aborted
      if (cancelled()) throw new Error("LOGINOM_CONNECTION_NOT_READY")
      let timer: ReturnType<typeof setTimeout> | undefined
      let abort: (() => void) | undefined
      try {
        await Promise.race([
          service.catalog(status.generation),
          new Promise<never>((_, reject) => {
            abort = () => reject(new Error("LOGINOM_CONNECTION_NOT_READY"))
            timer = setTimeout(abort, remaining)
            preparation.signal.addEventListener("abort", abort, { once: true })
          }),
        ])
      } finally {
        clearTimeout(timer)
        if (abort) preparation.signal.removeEventListener("abort", abort)
      }
      const current = await service.api.status()
      if (
        cancelled() ||
        runs.get(id) !== run ||
        Date.now() >= preparation.deadline ||
        current.generation !== status.generation ||
        current.state !== "ready"
      )
        throw new Error("LOGINOM_CONNECTION_NOT_READY")
    }
    const lease = service.acquire(`${owner}:${id}`, run.chat)
    if (!lease) throw new Error("LOGINOM_CONNECTION_NOT_READY")
    run.lease = lease
    return lease
  }
  async function handle(data: unknown) {
    const started = Date.now()
    if (state.closed) return
    if (
      !data ||
      typeof data !== "object" ||
      !("id" in data) ||
      typeof data.id !== "string" ||
      !("method" in data) ||
      typeof data.method !== "string"
    )
      return
    const input = "input" in data ? data.input : undefined
    if (data.method === "package-copy.status" || data.method === "package-copy.compare") {
      try {
        const result = data.method === "package-copy.status"
          ? await service.packageCopyStatus(Schema.decodeUnknownSync(CopyStatusRequest)(input))
          : await service.packageCopyCompare(Schema.decodeUnknownSync(CopyCompareRequest)(input))
        reply({ id: data.id, result })
      } catch (error) {
        reply({ id: data.id, ...hostFailure(error) })
      }
      return
    }
    if (data.method === "busy") {
      try {
        const { session } = Schema.decodeUnknownSync(Schema.Struct({ session: Schema.NonEmptyString }))(input)
        const chat = createHash("sha256").update(session).digest("hex")
        const generation = [...runs.values()].find((run) => run.chat === chat)?.lease?.generation
          ?? service.recoveries.get(chat)?.generation ?? (await service.api.status()).generation
        reply({ id: data.id, result: await service.busySnapshot(generation, chat) })
      } catch (error) {
        reply({ id: data.id, ...hostFailure(error) })
      }
      return
    }
    if (data.method === "checkStepState") {
      try {
        const check = Schema.decodeUnknownSync(StepCheckRequest)(input)
        const chat = createHash("sha256").update(check.sessionID).digest("hex")
        if ([...runs.values()].some((run) => run.chat === chat && run.dispatching)) {
          reply({ id: data.id, result: { state: "busy", retryAvailable: false } })
          return
        }
        const durable = service.writes?.find(chat, undefined, check.operationId)
        if (durable && (durable.status === "unknown" || service.writes?.active(durable))) {
          const result = await service.checkRecordedStep(durable)
          reply({ id: data.id, result: result.observation })
          return
        }
        const lost = lostStepReplies.get(chat)
        if (lost && lost.operationId !== check.operationId) {
          reply({ id: data.id, result: { state: "unavailable", retryAvailable: false } })
          return
        }
        const result = await service.checkStepState(chat, check.operationId, lost?.generation)
        if (result === "owner_lost") throw Error("LOGINOM_REPLY_INVALID")
        if (lost && lost.effect !== "node" && result.state === "observed" && result.step.outcome === "released") {
          reply({ id: data.id, result: { state: "unavailable", retryAvailable: false } })
          return
        }
        if (lost && result.state === "observed" && stepWriteVerdict(result.step, result.retryAvailable)) {
          for (const id of lost.journalIds) await service.journal.settle(id, true)
          lostStepReplies.delete(chat)
          if (!service.journal.pending().length) {
            service.recoveries.get(chat)?.reconciled()
            service.recoveries.delete(chat)
          }
        }
        reply({ id: data.id, result: result.state === "observed" && service.writes?.pending(chat).length
          ? { ...result, retryAvailable: false, step: { ...result.step, retryAvailable: false } } : result })
      } catch (error) {
        reply({ id: data.id, ...hostFailure(error) })
      }
      return
    }
    if (!input || typeof input !== "object" || !("run" in input) || typeof input.run !== "string") {
      reply({ id: data.id, error: "LOGINOM_HOST_REQUEST_FAILED" })
      return
    }
    try {
      if (data.method === "nodeOutput") {
        const request = Schema.decodeUnknownSync(Schema.Struct({ session: Schema.NonEmptyString, receipt: NodeOutputReceipt }))(input)
        const chat = createHash("sha256").update(request.session).digest("hex")
        const busy = [...acquiring.values()].includes(chat) || [...runs.values()].some((run) => run.chat === chat && run.calls > 0)
        const result = busy || service.recoveries.has(chat) || service.journal.pending().length || service.writes?.pending(chat).length
          ? null
          : await service.readNodeOutput(chat, request.receipt)
        reply({ id: data.id, result })
        return
      }
      const hasPackageInput = "packageInput" in input && input.packageInput !== undefined
      if (hasPackageInput && (data.method !== "call" || !("name" in input) || input.name !== prepareTool.name))
        throw new Error("LOGINOM_SCOPE_DENIED")
      const packageInput = hasPackageInput ? Schema.decodeUnknownSync(PackageInput)(input.packageInput) : undefined
      if (packageInput) {
        const args = "args" in input ? input.args : undefined
        if (
          !args ||
          typeof args !== "object" ||
          !("intent" in args) ||
          args.intent !== "open_package" ||
          "package_path" in args ||
          "local_package_path" in args ||
          "workflow_ref" in args ||
          !packageInput.file.name.toLowerCase().endsWith(".lgp")
        )
          throw new Error("LOGINOM_SCOPE_DENIED")
      }
      if (data.method === "acquire") {
        if (
          !("session" in input) ||
          typeof input.session !== "string" ||
          !input.session ||
          runs.has(input.run) ||
          acquiring.has(input.run)
        )
          throw new Error("LOGINOM_RUN_INVALID")
        const chat = chatId(input.session)
        if (service.recoveries.has(chat) || service.journal.pending().length)
          throw new Error("LOGINOM_RECOVERY_REQUIRED")
        if ([...runs.values()].some((run) => run.chat === chat) || [...acquiring.values()].includes(chat))
          throw new Error("LOGINOM_CALL_BUSY")
        // Reserve the local identity before yielding; no connection lease is needed.
        acquiring.set(input.run, chat)
        try {
          const status = await service.api.status()
          await service.retireRuntime(chat)
          lostStepReplies.delete(chat)
          service.resetRestarts(chat)
          if (state.closed) throw new Error("LOGINOM_HOST_CLOSED")
          runs.set(input.run, {
            chat,
            sessionID: input.session,
            calls: 0,
            dispatching: false,
            released: false,
            active: new Set(),
            scopes: Promise.resolve(),
            browserDispatching: false,
            applyingScope: false,
            catalog: new Set([prepareTool.name]),
            admitted: new Set(),
          })
          reply({ id: data.id, result: { generation: status.generation } })
        } finally {
          acquiring.delete(input.run)
        }
        return
      }
      const run = runs.get(input.run)
      if (!run || run.released) throw new Error("LOGINOM_RUN_INVALID")
      if (data.method === "packageUploadTarget") {
        // A check of an attached package needs a copy of it in Loginom. This names the place, nothing more.
        const profile = run.scope?.profile
        if ((profile !== "package-review" && !HostTaskScope.isAutomationProfile(profile)) || run.applyingScope)
          throw Error("LOGINOM_SCOPE_DENIED")
        const preview = Schema.decodeUnknownSync(PackagePreview)(input)
        const connection = await service.api.status()
        if (!connection.generation) throw Error("LOGINOM_CONFIG_REQUIRED")
        if (state.closed || run.released) throw Error("LOGINOM_RUN_ABORTED")
        if (run.lease && run.lease.generation !== connection.generation) throw Error("LOGINOM_CONNECTION_NOT_READY")
        const folder = service.uploadDirectory(connection.generation)
        const destination = packageUploadDestination({
          ...preview,
          generation: connection.generation,
          chat: run.chat,
          folder,
        })
        const publicStand = new URL(connection.url).hostname === new URL(Product.connection.url).hostname
        const result = {
          generation: connection.generation, folder, destination,
          ...(!publicStand && { approvalScope: "conversation" }),
        }
        reply({ id: data.id, result }, connection.generation)
        return
      }
      if (data.method === "release") {
        run.released = true
        run.packagePreparation?.abort()
        run.packageInspectController?.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
        run.dashboardController?.abort()
        run.cancelPackageCopy?.()
        if (!run.calls) {
          await release(input.run, run)
        }
        reply({ id: data.id, result: true })
        return
      }
      if (data.method === "scope") {
        const previous = run.scopes
        const next = Promise.withResolvers<void>()
        run.scopes = next.promise
        await previous
        run.calls++
        try {
          if (state.closed || run.released) throw new Error("LOGINOM_SCOPE_DENIED")
          const request = Schema.decodeUnknownSync(HostTaskScope.Request)(input)
          if (request.mode === "bind") {
            if (
              run.calls > 1 ||
              run.browserDispatching ||
              (run.scope &&
                (run.scope.taskMessageID === request.scope.taskMessageID
                  ? run.scope.profile !== request.scope.profile
                  : request.scope.profile !== "default"))
            )
              throw new Error("LOGINOM_SCOPE_DENIED")
            run.scope = request.scope
            run.pendingScope = undefined
          }
          if (request.mode === "request") {
            if (
              !run.scope ||
              run.scope.taskMessageID !== request.scope.taskMessageID ||
              request.scope.profile === "default" ||
              !HostTaskScope.permits(run.pendingScope?.profile ?? run.scope.profile, request.scope.profile)
            )
              throw new Error("LOGINOM_SCOPE_DENIED")
            run.pendingScope = request.scope
          }
          if (request.mode === "apply") {
            run.applyingScope = true
            const pending = run.pendingScope
            run.pendingScope = undefined
            if (
              !run.scope ||
              !pending ||
              pending.taskMessageID !== request.scope.taskMessageID ||
              pending.profile !== request.scope.profile ||
              run.calls > 1 ||
              run.browserDispatching
            )
              throw new Error("LOGINOM_SCOPE_DENIED")
            run.scope = pending
          }
          reply({ id: data.id, result: request.scope }, run.lease?.generation)
        } catch {
          throw new Error("LOGINOM_SCOPE_DENIED")
        } finally {
          run.applyingScope = false
          next.resolve()
          run.calls--
          if (run.released && !run.calls) await release(input.run, run)
        }
        return
      }
      if (["dashboardRead", "dashboardPublish", "dashboardVersions", "dashboardDelete"].includes(data.method)) {
        if (run.scope?.profile !== "loginom-dashboard" || run.applyingScope) throw new Error("LOGINOM_SCOPE_DENIED")
        if (run.dispatching) throw new Error("LOGINOM_CALL_BUSY")
        run.dispatching = true
        run.calls++
        const controller = new AbortController()
        run.dashboardController = controller
        try {
          const status = await service.api.status()
          const request = { ...input, generation: status.generation }
          const result = await (async () => {
            switch (data.method) {
              case "dashboardRead": return service.readDashboard(Schema.decodeUnknownSync(DashboardRead)(request), controller.signal)
              case "dashboardPublish": return service.publishDashboard(Schema.decodeUnknownSync(DashboardPublish)(request), controller.signal)
              case "dashboardVersions": return {
                generation: status.generation,
                versions: await service.listDashboardVersions(Schema.decodeUnknownSync(DashboardRead)(request), controller.signal),
              }
              case "dashboardDelete": return service.deleteDashboard(Schema.decodeUnknownSync(DashboardDelete)(input), controller.signal)
            }
          })()
          reply({ id: data.id, result }, status.generation)
        } finally {
          run.dashboardController = undefined
          run.dispatching = false
          run.calls--
          if (run.released && !run.calls) await release(input.run, run)
        }
        return
      }
      if (data.method === "packageInspect") {
        const profile = run.scope?.profile
        if (run.applyingScope || (profile !== "package-review" && !HostTaskScope.isAutomationProfile(profile)))
          throw Error("LOGINOM_SCOPE_DENIED")
        if (run.dispatching || run.browserDispatching) throw Error("LOGINOM_CALL_BUSY")
        const request = Schema.decodeUnknownOption(PackageInspectRequest)(input)
        if (Option.isNone(request)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
        const controller = new AbortController()
        run.packageInspectController = controller
        run.dispatching = true
        run.calls++
        try {
          // The application may still be connecting: wait for it, as opening a package does.
          const deadline = Date.now() + 60_000
          let status = await service.api.status()
          while (status.state === "starting" && Date.now() < deadline) {
            await delay(200, undefined, { signal: controller.signal }).catch(() => undefined)
            controller.signal.throwIfAborted()
            status = await service.api.status()
          }
          controller.signal.throwIfAborted()
          if (!status.generation) throw Error("LOGINOM_CONFIG_REQUIRED")
          if (run.lease && run.lease.generation !== status.generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
          const result = await service.inspectStoredPackage({ generation: status.generation, path: request.value.path }, controller.signal)
          reply({ id: data.id, result }, status.generation)
        } finally {
          run.packageInspectController = undefined
          run.dispatching = false
          run.calls--
          if (run.released && !run.calls) await release(input.run, run)
        }
        return
      }
      if (data.method === "packageCopy") {
        const request = Schema.decodeUnknownSync(CopyRequest)(input)
        if (run.scope?.profile === "loginom-dashboard" || run.applyingScope) throw Error("LOGINOM_SCOPE_DENIED")
        if (run.dispatching || run.browserDispatching) throw Error("LOGINOM_CALL_BUSY")
        if (service.journal.pending().length) throw Error("LOGINOM_RECOVERY_REQUIRED")
        run.dispatching = true
        run.browserDispatching = true
        run.calls++
        const notApplied = { failure: { code: "not_applied", data: {} } }
        const writes = service.writes
        let write: WriteRecord | undefined
        let cancelled = false
        let interruptRuntime: (() => void) | undefined
        run.cancelPackageCopy = () => {
          if (cancelled) return
          cancelled = true
          interruptRuntime?.()
        }
        try {
          const lease = await connectionLease(input.run, run)
          if (cancelled) {
            reply({ id: data.id, result: notApplied }, lease.generation)
            return
          }
          const mutation = request.action === "check-save"
            ? { action: "save-version" as const, revision: request.revision, fingerprint: request.fingerprint }
            : request
          const target = mutation.action === "open"
            ? undefined
            : await service.copyWriteTarget(lease.generation, run.chat, mutation)
          if (target && mutation.action !== "save-version") {
            for (const path of target.paths) {
              if (cancelled || state.closed || run.released) break
              const closed = await service.closeOwnedPackageView(lease.generation, path)
              if (closed === "closed") continue
              reply({ id: data.id, result: { failure: { code: "package_busy", data: {
                packagePath: path, ...(closed === "busy" ? { kind: "other_loginom_session" }
                  : { kind: "read_only", lockMarker: "unknown" }),
              } } } }, lease.generation)
              return
            }
          }
          if (cancelled || state.closed || run.released) {
            reply({ id: data.id, result: notApplied }, lease.generation)
            return
          }
          const runtime = await service.runtime(lease.generation, run.chat, run.sessionID)
          if (cancelled) {
            reply({ id: data.id, result: notApplied }, lease.generation)
            return
          }
          const rollbackFailure = await service.rollbackPackageCopy(lease.generation, run.chat, runtime)
          if (rollbackFailure) {
            reply({ id: data.id, result: { failure: rollbackFailure } }, lease.generation)
            return
          }
          if (cancelled || state.closed || run.released) {
            reply({ id: data.id, result: notApplied }, lease.generation)
            return
          }
          let legacyID: string | undefined
          if (writes && target) {
            try {
              const { legacyRecord, ...writeTarget } = target
              // Older Host receipts omitted the ID of an older Runtime record.
              const key = JSON.stringify(["packageCopy", mutation], (field, value) =>
                legacyRecord && field === "recordID" ? undefined : value)
              const copySave = mutation.action === "save-version" && "revision" in mutation
                ? { revision: mutation.revision, fingerprint: mutation.fingerprint } : undefined
              const copyRetryKey = copySave ? packageCopySaveKey(copySave) : createHash("sha256").update(key).digest("hex")
              // The one place where an unknown outcome still stops: publishing over the user's files. The same action
              // resumes from its own journal; another one waits until that outcome is known.
              if (writes.pending(run.chat).some((entry) => entry.operation.startsWith("packageCopy.") &&
                (entry.copyRetryKey !== copyRetryKey || entry.copyScope !== target.copyScope) &&
                entry.server === service.writeServer(lease.generation))) {
                reply({ id: data.id, result: { failure: { code: "state_check_required", data: {} } } }, lease.generation)
                return
              }
              write = await writes.begin({
                chat: run.chat, server: service.writeServer(lease.generation), generation: lease.generation,
                turn: data.id, call: data.id, effect: "package", operation: `packageCopy.${mutation.action}`,
                copyRetryKey, ...writeTarget,
                ...(copySave && { copySave }),
                receipt: { owner: randomUUID(), operationID: null, fresh: false },
                baseline: { document: null, workflow: null, packagePath: null, savedDigest: null, draft: false },
              })
            } catch (error) {
              if (hostFailure(error).error !== "LOGINOM_PACKAGE_BUSY") throw error
              reply({ id: data.id, result: { failure: { code: "state_check_required", data: {} } } }, lease.generation)
              return
            }
          } else if (!writes && target) {
            legacyID = await service.journal.begin(run.chat, lease.generation)
            run.active.add(legacyID)
          }
          if (cancelled || state.closed || run.released) {
            if (write?.status === "not_applied") await writes?.finish(write, "not_applied")
            if (legacyID) {
              await service.journal.settle(legacyID, true)
              run.active.delete(legacyID)
            }
            reply({ id: data.id, result: notApplied }, lease.generation)
            return
          }
          if (write) await service.verifyAcceptedWrite(write, runtime)
          if (write) await writes?.dispatch(write)
          if (cancelled || state.closed || run.released) {
            if (write?.status === "not_applied") await writes?.finish(write, "not_applied")
            reply({ id: data.id, result: notApplied }, lease.generation)
            return
          }
          interruptRuntime = () => { void runtime.request("interrupt").catch(() => undefined) }
          const result = await runtime.request("packageCopy", request, 360_000)
            .then(Schema.decodeUnknownSync(CopyReply))
            .catch(() => undefined)
          interruptRuntime = undefined
          if (!result) {
            if (legacyID) await abandon(run)
            service.markRuntimeStale(run.chat)
            reply({ id: data.id, result: { failure: { code: "state_check_required", data: {} } } }, lease.generation)
            return
          }
          if (write) {
            if ("output" in result) {
              if (request.action === "check-save") {
                if (Schema.is(CopySaveCheck)(result.output)) {
                  await writes?.finish(write, result.output.kind === "saved" ? "applied" : "not_applied")
                }
              } else {
                await writes?.finish({ ...write, changedPath: result.changedPath }, "applied")
              }
            } else if (write.status !== "unknown" && result.failure.code !== "state_check_required" &&
                       result.failure.code !== "rollback_path_occupied") {
              await writes?.finish(write, "not_applied")
            }
          }
          if (legacyID) {
            await service.journal.settle(legacyID, true)
            run.active.delete(legacyID)
          }
          if ("failure" in result && result.failure.code === "package_busy") {
            const candidate = { sessionID: run.sessionID, packagePath: result.failure.data.packagePath }
            const access = Schema.is(PackageRecheck)(candidate)
              ? await service.packageAccess(candidate, { chat: run.chat, generation: lease.generation }, true).catch(() => undefined)
              : undefined
            if (access?.kind === "other_conversation") {
              const dataForCopy = { packagePath: access.packagePath, kind: access.kind, sessionID: access.sessionId }
              reply({ id: data.id, result: { failure: { code: "package_busy", data: dataForCopy } } }, lease.generation)
              return
            }
          }
          reply({ id: data.id, result: "output" in result ? { output: result.output } : result }, lease.generation)
        } finally {
          if (write) writes?.release(write)
          run.cancelPackageCopy = undefined
          run.dispatching = false
          run.browserDispatching = false
          run.calls--
          if (run.released && !run.calls) await release(input.run, run)
        }
        return
      }
      if (run.scope?.profile === "loginom-dashboard" && data.method === "call") throw new Error("LOGINOM_SCOPE_DENIED")
      const browserCall =
        data.method === "call" &&
        "name" in input &&
        typeof input.name === "string" &&
        !knowledgeTools.has(input.name) &&
        input.name !== diagnosticTool.name
      const referenceCall = ["referenceReserve", "referenceAdmit", "referenceDiscard"].includes(data.method)
      const artifactPreview = data.method === "artifactUploadTarget"
      if (
        (data.method === "admit" || referenceCall || artifactPreview || browserCall) &&
        (run.applyingScope ||
          !HostTaskScope.isAutomationProfile(run.scope?.profile) ||
          ((data.method === "admit" || referenceCall || artifactPreview) &&
            !service.hasRuntime(run.lease?.generation ?? -1, run.chat)) ||
          (artifactPreview && !run.catalog.has("dock_artifact_deliver")) ||
          (browserCall &&
            "name" in input &&
            typeof input.name === "string" &&
            (!run.catalog.has(input.name) || (isBrowserRecoveryTool(input.name) && !service.browserRecovery))))
      )
        throw new Error("LOGINOM_SCOPE_DENIED")
      if (data.method !== "interrupt" && service.journal.pending().length) throw new Error("LOGINOM_RECOVERY_REQUIRED")
      const args = "args" in input ? input.args : undefined
      if (browserCall && input.name === "dock_operation_inspect" &&
        (run.dispatching || ("reviewReceiptOnly" in input && input.reviewReceiptOnly === true))) {
        const request = decodeReviewInspect(args)
        if (!run.browserRuntime || Option.isNone(request)) throw Error("LOGINOM_CALL_BUSY")
        if (!("userMessage" in input) || typeof input.userMessage !== "string") throw Error("LOGINOM_CALL_INVALID")
        // Use the active dispatch's runtime without taking over its lease or journal.
        const generation = run.lease?.generation
        const result = await run.browserRuntime.request("inspectReviewingSave", {
          operationId: request.value.operation_id,
        }, 5_000)
        if (result === null) throw Error("LOGINOM_CALL_BUSY")
        if (!Schema.is(DockReply)(result)) throw Error("LOGINOM_REPLY_INVALID")
        reply({ id: data.id, result }, generation)
        return
      }
      // Refuse competing calls before durable admission. The active call keeps its
      // own journal and lease; a known no-dispatch refusal is not uncertainty.
      if ((data.method === "call" || referenceCall) && run.dispatching) throw new Error("LOGINOM_CALL_BUSY")
      const releaseBrowser = browserCall ? service.reserveBrowserDispatch(run.chat) : undefined
      if (browserCall && !releaseBrowser) throw new Error("LOGINOM_CALL_BUSY")
      if (data.method === "call" || referenceCall) run.dispatching = true
      const preparing = data.method === "call" && "name" in input && input.name === prepareTool.name
      if (packageInput || preparing) run.packagePreparation = new AbortController()
      const timeout = args && typeof args === "object" && "timeout_ms" in args ? args.timeout_ms : undefined
      const preparation =
        preparing &&
        (timeout === undefined ||
          (typeof timeout === "number" && Number.isInteger(timeout) && timeout >= 1 && timeout <= 120_000))
          ? {
              deadline:
                started +
                (typeof timeout === "number" && Number.isInteger(timeout) && timeout >= 1 && timeout <= 120_000
                  ? timeout
                  : 120_000),
              signal: run.packagePreparation!.signal,
              waited: false,
            }
          : undefined
      const packageAborted = () =>
        packageInput && (state.closed || run.released || run.packagePreparation?.signal.aborted)
      if (browserCall || referenceCall) run.browserDispatching = true
      run.calls++
      try {
        if (data.method === "tools") {
          if (run.scope?.profile === "loginom-dashboard") {
            reply({ id: data.id, result: { tools: [] } })
            return
          }
          const status = await service.api.status()
          const automation = HostTaskScope.isAutomationProfile(run.scope?.profile)
          const generation = run.lease?.generation ?? status.generation
          const knowledge =
            run.lease || status.state === "ready"
              ? catalogTools(await service.catalog(generation).catch(() => ({ tools: [] }))).filter((tool) =>
                  knowledgeTools.has(tool.name),
                )
              : []
          // Listing an existing browser is an external operation; an empty local
          // catalog must remain usable when that connection cannot be leased.
          if (automation && !run.lease && service.hasRuntime(generation, run.chat))
            await connectionLease(input.run, run).catch(() => undefined)
          const listed =
            automation && run.lease && service.hasRuntime(run.lease.generation, run.chat)
              ? await (await service.runtime(run.lease.generation, run.chat, run.sessionID)).request("list")
              : undefined
          // The runtime lists recovery tools only under its own capability; the host
          // independently withholds them unless this launch carries it too.
          const browser =
            listed && typeof listed === "object" && "prepared" in listed && listed.prepared === true
              ? catalogTools(listed).filter((tool) => service.browserRecovery || !isBrowserRecoveryTool(tool.name))
              : []
          run.catalog = new Set([prepareTool.name, ...browser.map((tool) => tool.name)])
          reply(
            {
              id: data.id,
              result: {
                tools: [
                  ...knowledge,
                  ...(automation ? [prepareTool] : []),
                  diagnosticTool,
                  ...browser.filter(
                    (tool) =>
                      !knowledgeTools.has(tool.name) && ![prepareTool.name, diagnosticTool.name].includes(tool.name),
                  ),
                ],
              },
            },
            run.lease?.generation ?? status.generation,
          )
          return
        }
        if (data.method === "admit") {
          if (
            !("userMessage" in input) ||
            typeof input.userMessage !== "string" ||
            !("files" in input) ||
            !Array.isArray(input.files) ||
            !input.files.every(
              (file): file is InputFile =>
                !!file && typeof file === "object" && typeof file.name === "string" && typeof file.data === "string",
            )
          )
            throw new Error("LOGINOM_INPUT_INVALID")
          if (input.files.some((file) => file.name.toLowerCase().endsWith(".lgp")))
            throw new Error("LOGINOM_SCOPE_DENIED")
          const lease = await connectionLease(input.run, run)
          const runtime = await service.runtime(lease.generation, run.chat, run.sessionID)
          const files = await service.inputs(lease.generation, run.chat, input.userMessage, input.files)
          if (run.admitted.has(input.userMessage)) {
            reply({ id: data.id, result: [] }, lease.generation)
            return
          }
          if (state.closed) throw new Error("LOGINOM_HOST_CLOSED")
          const result = await runtime.request("admit", { files, userMessage: input.userMessage })
          run.admitted.add(input.userMessage)
          reply(
            {
              id: data.id,
              result,
            },
            lease.generation,
          )
          return
        }
        if (artifactPreview) {
          const target = Schema.decodeUnknownSync(ArtifactPreview)(input)
          const lease = await connectionLease(input.run, run)
          if (!service.hasRuntime(lease.generation, run.chat)) throw Error("LOGINOM_SCOPE_DENIED")
          const runtime = await service.runtime(lease.generation, run.chat)
          reply({ id: data.id, result: await runtime.request("artifactUploadTarget", target) }, lease.generation)
          return
        }
        if (referenceCall) {
          const lease = await connectionLease(input.run, run)
          const owner = {
            run: input.run,
            chat: run.chat,
            userMessage: run.scope!.taskMessageID,
            generation: lease.generation,
          }
          if (data.method === "referenceDiscard") {
            if (!("grant" in input) || typeof input.grant !== "string") throw Error("LOGINOM_INPUT_INVALID")
            await service.references.discard(owner, input.grant)
            reply({ id: data.id, result: { discarded: true } }, lease.generation)
            return
          }
          if (data.method === "referenceReserve") {
            if (
              !("userMessage" in input) ||
              input.userMessage !== owner.userMessage ||
              !("name" in input) ||
              typeof input.name !== "string" ||
              !("snapshot" in input)
            )
              throw Error("LOGINOM_INPUT_INVALID")
            const result = await service.references.reserve(
              owner,
              input.name,
              input.snapshot as FileReference["snapshot"],
            )
            reply({ id: data.id, result }, lease.generation)
            return
          }
          if (!("reference" in input) || !input.reference || typeof input.reference !== "object")
            throw Error("LOGINOM_INPUT_INVALID")
          const reference = await service.references.commit(owner, input.reference as FileReference)
          if (state.closed || run.released) throw Error("LOGINOM_HOST_CLOSED")
          const runtime = await service.runtime(lease.generation, run.chat, run.sessionID)
          const result = await runtime.request("admitReference", { reference })
          reply({ id: data.id, result }, lease.generation)
          return
        }
        if (data.method === "interrupt") {
          if (run.packageInspectController) {
            run.packageInspectController.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
            reply({ id: data.id, result: true }, run.lease?.generation)
            return
          }
          run.packagePreparation?.abort()
          run.dashboardController?.abort()
          if (run.cancelPackageCopy) {
            run.cancelPackageCopy()
            reply({ id: data.id, result: true }, run.lease?.generation)
            return
          }
          if (!run.lease) {
            const status = await service.api.status()
            if (service.hasRuntime(status.generation, run.chat)) await connectionLease(input.run, run)
          }
          if (!run.lease) {
            reply({ id: data.id, result: true })
            return
          }
          await service.knowledge(run.lease.generation).request("interrupt", { run: `${owner}:${input.run}` })
          if (!service.hasRuntime(run.lease.generation, run.chat)) {
            reply({ id: data.id, result: true })
            return
          }
          const runtime = await service.runtime(run.lease.generation, run.chat, run.sessionID)
          await runtime.request("interrupt")
          reply({ id: data.id, result: true })
          return
        }
        if (
          data.method !== "call" ||
          !("name" in input) ||
          typeof input.name !== "string" ||
          !("userMessage" in input) ||
          typeof input.userMessage !== "string"
        )
          throw new Error("LOGINOM_CALL_INVALID")
        if (knowledgeTools.has(input.name)) {
          const lease = await connectionLease(input.run, run)
          const result = await service.knowledge(lease.generation).request("call", {
            run: `${owner}:${input.run}`,
            id: data.id,
            name: input.name,
            arguments: "args" in input ? input.args : undefined,
          })
          reply({ id: data.id, result }, lease.generation)
          return
        }
        if (input.name === "dock_diagnostics") {
          const status = await service.api.status()
          reply(
            {
              id: data.id,
              result: { content: [{ type: "text", text: JSON.stringify(status) }], structuredContent: status },
            },
            run.lease?.generation ?? status.generation,
          )
          return
        }
        const admissions = Schema.decodeUnknownSync(Admissions)(
          "admissions" in input && input.admissions !== undefined ? input.admissions : [],
        )
        if (admissions.some((admission) => admission.files.some((file) => file.name.toLowerCase().endsWith(".lgp"))))
          throw new Error("LOGINOM_SCOPE_DENIED")
        const lease = await connectionLease(input.run, run, preparation)
        const target = packageInput?.target
        if (
          target &&
          (target.generation !== lease.generation || target.folder !== service.uploadDirectory(lease.generation))
        )
          throw Error("LOGINOM_CONNECTION_NOT_READY")

        if (packageInput && target && target.destination !== packageUploadDestination({
          generation: lease.generation,
          chat: run.chat,
          admissionID: packageInput.admissionID,
          name: packageInput.file.name,
          folder: target.folder,
        })) throw Error("LOGINOM_INPUT_INVALID")
        if (input.name !== prepareTool.name && !service.hasRuntime(lease.generation, run.chat))
          throw new Error("LOGINOM_SCOPE_DENIED")
        const approvedReadExports = runsChain(input.name, args) && "approvedReadExports" in input
          ? Schema.decodeUnknownSync(ReadExports)(input.approvedReadExports)
          : undefined
        if ("planReadExports" in input && input.planReadExports === true) {
          if (!runsChain(input.name, args) || input.userMessage !== run.scope?.taskMessageID) throw Error("LOGINOM_SCOPE_DENIED")
          const runtime = await service.runtime(lease.generation, run.chat, run.sessionID)
          const result = await runtime.request("call", { name: input.name, arguments: args, planReadExports: true, approvedReadExports }, 20_000)
          reply({ id: data.id, result: Schema.decodeUnknownSync(ReadExports)(result) }, lease.generation)
          return
        }
        const stepWrite = stepWriteTool(input.name, args)
        const lost = lostStepReplies.get(run.chat)
        if (stepWrite && lost) throw uncertainCall(lost.operationId)
        const copyPreparation = input.name === prepareTool.name && args && typeof args === "object" &&
          "copy_for_edit" in args && args.copy_for_edit === true
        const callArgs = stepWrite && input.name === "dock_action_run" && args && typeof args === "object"
          && (!("operation_id" in args) || args.operation_id === undefined)
          ? { ...args, operation_id: randomUUID() }
          : args
        const requestedOperationId = callArgs && typeof callArgs === "object" && "operation_id" in callArgs
          && Schema.is(StepOperationId)(callArgs.operation_id)
          ? callArgs.operation_id : undefined
        const stepId = stepWrite ? requestedOperationId : undefined
        const browserAction = input.name === browserRecoveryToolName && callArgs && typeof callArgs === "object"
          && "action" in callArgs ? callArgs.action : undefined
        const recovery = { id: undefined as string | undefined }
        const writes = service.writes
        let write: WriteRecord | undefined
        let resumingWrite = false
        let dispatched = false
        try {
          const packageAdmission = packageInput
            ? {
                userMessage: packageInput.admissionID,
                files: await service.inputs(lease.generation, run.chat, packageInput.admissionID, [packageInput.file]),
              }
            : undefined
          if (packageAborted()) throw new Error("LOGINOM_RUN_ABORTED")
          // A dead runtime is replaced before admission. Past the relaunch limit this
          // is a known refusal, not an uncertain dispatch.
          if (!service.hasRuntime(lease.generation, run.chat)) {
            run.admitted.clear()
            run.catalog = new Set([prepareTool.name])
          }
          const runtime = await service.runtime(lease.generation, run.chat, run.sessionID, preparation)
          if (packageAborted()) throw new Error("LOGINOM_RUN_ABORTED")
          const packageArtifact = packageAdmission && target
            ? await runtime.request("admit", packageAdmission).then((value) => {
                const [artifact] = Schema.decodeUnknownSync(PackageAdmission)(value)
                if (artifact.upload.destination !== target.destination)
                  throw Error("LOGINOM_INPUT_INVALID")

                return { artifactID: artifact.artifact_id, uploadGrantID: artifact.upload.grant_id }
              })
            : undefined
          if (packageAborted()) throw new Error("LOGINOM_RUN_ABORTED")
          for (const admission of admissions) {
            const files = await service.inputs(lease.generation, run.chat, admission.userMessage, [...admission.files])
            if (run.admitted.has(admission.userMessage)) continue
            await runtime.request("admit", { files, userMessage: admission.userMessage })
            run.admitted.add(admission.userMessage)
          }
          if (packageAborted()) throw new Error("LOGINOM_RUN_ABORTED")
          await service.assertBrowserDispatchIdle(runtime)
          if (
            preparation?.waited &&
            (state.closed || run.released || preparation.signal.aborted || Date.now() >= preparation.deadline)
          )
            throw new Error("LOGINOM_CONNECTION_NOT_READY")
          const invocation = "invocation" in input ? Schema.decodeUnknownSync(Invocation)(input.invocation) : undefined
          const server = writes ? service.writeServer(lease.generation) : undefined
          if (writes && server) {
            const intent = Schema.decodeUnknownSync(WriteIntent)(await runtime.request("write-outcome.prepare", {
              name: input.name, arguments: callArgs, ...(packageArtifact ? { packageArtifact } : {}),
            }, writeOutcomePrepareTimeout))
            // A copy with no valid source cannot be dispatched. An empty target list would
            // instead make it conflict with every pending write on the server.
            if (copyPreparation && intent.effect === "package" && intent.baseline.packagePath === null) {
              const refusal = {
                status: "NOT_APPLIED", effect_possible: false, cleanup_complete: true, prepared: false,
                error: { code: "REQUEST_REJECTED", message: "An exact absolute package path is required" },
              }
              reply({ id: data.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify(refusal) }] } }, lease.generation)
              return
            }
            if (intent.effect === "control") {
              // The runtime knows its own operations: a stop or a release of an unknown one changes nothing there.
            } else if (intent.effect !== "read") {
              const rollbackFailure = await service.rollbackPackageCopy(lease.generation, run.chat, runtime)
              // A leftover of an earlier copy matters to the next copy only; a step in the open package goes on.
              if (rollbackFailure && copyPreparation) {
                if (rollbackFailure.code === "rollback_path_occupied")
                  throw hostException({ error: "LOGINOM_COPY_ROLLBACK_PATH_OCCUPIED", details: rollbackFailure.data })
                throw new Error("LOGINOM_COPY_ROLLBACK_UNCONFIRMED")
              }
              // Desktop holds one durable write for the whole browser lease. Only this run can continue
              // that exact start, and only the same runtime can return the page to Dock.
              const browser = run.recoveryWrite && run.recovery && intent.effect === "other" &&
                (isRecoveryBrowserTool(input.name) && intent.receipt.operationID === null ||
                  (browserAction === "finish" || browserAction === "stop") && requestedOperationId === run.recovery &&
                    intent.receipt.operationID === run.recovery)
              const resume = input.name === "dock_node_resume" && stepId === intent.receipt.operationID
              // The same runtime continues its own delivery job from the original upload receipt.
              const deliveryResume = input.name === "dock_artifact_delivery_resume" && requestedOperationId !== undefined &&
                requestedOperationId === intent.receipt.operationID
              const original = resume || deliveryResume || browser
                ? writes.pending(run.chat).find(entry => entry.generation === lease.generation &&
                    entry.receipt.owner === intent.receipt.owner && entry.server === server &&
                    (resume ? entry.effect === "node" && entry.receipt.operationID === stepId :
                      deliveryResume ? entry.operation === "dock_artifact_deliver" && entry.receipt.operationID === requestedOperationId :
                      entry.id === run.recoveryWrite && entry.operation === browserRecoveryToolName &&
                      entry.receipt.operationID === run.recovery && entry.baseline.document === intent.baseline.document &&
                      entry.baseline.workflow === intent.baseline.workflow && entry.baseline.packagePath === intent.baseline.packagePath))
                : undefined
              if (browser && !original) throw uncertainCall(run.recovery)
              if (original) {
                if (!writes.reserveCheck(original)) throw Error("LOGINOM_CALL_BUSY")
                write = original
                resumingWrite = true
              } else {
                const editsCopy = input.name === prepareTool.name && callArgs && typeof callArgs === "object"
                  && "copy_for_edit" in callArgs && callArgs.copy_for_edit === true
                const packagePath = editsCopy && "package_path" in callArgs ? callArgs.package_path : null
                const copyTarget = editsCopy ? {
                  copyRetryKey: createHash("sha256").update(JSON.stringify(["prepareCopy", "intent" in callArgs ? callArgs.intent : null,
                    packagePath, "operation_id" in callArgs ? callArgs.operation_id : null])).digest("hex"),
                  ...await service.copyWriteTarget(lease.generation, run.chat, { action: "begin", originalPath: packagePath }),
                } : undefined
                // An earlier step of this chat could have sent its data outside; only the user agrees to send it again.
                const sent = intent.outside ? writes.pending(run.chat).filter((entry) => entry.outside) : []
                if (sent.length && !("repeatOutside" in input && input.repeatOutside === true))
                  throw hostException("LOGINOM_REPEAT_OUTSIDE")
                write = await writes.begin({ ...intent, ...(invocation ?? { turn: input.userMessage, call: data.id }),
                  generation: lease.generation, chat: run.chat, server,
                  ...copyTarget,
                }, { stopped: () => state.closed || run.released || packageAborted() === true })
                for (const entry of sent) await writes.clear(entry)
              }
            }
          } else {
            recovery.id = await service.journal.begin(run.chat, lease.generation)
            run.active.add(recovery.id)
          }
          if (!service.hasRuntime(lease.generation, run.chat) || packageAborted()) {
            // Exit during journal admission precedes dispatch. Settle this unused
            // record, and require explicit preparation before a replacement owner.
            if (recovery.id) {
              await service.journal.settle(recovery.id, true)
              run.active.delete(recovery.id)
              recovery.id = undefined
            }
            throw new Error(packageAborted() ? "LOGINOM_RUN_ABORTED" : "LOGINOM_SCOPE_DENIED")
          }
          if (state.closed) throw new Error("LOGINOM_HOST_CLOSED")
          const remaining = preparation?.waited ? preparation.deadline - Date.now() : undefined
          if (remaining !== undefined && (remaining <= 0 || preparation!.signal.aborted || run.released)) {
            if (recovery.id) {
              await service.journal.settle(recovery.id, true)
              run.active.delete(recovery.id)
              recovery.id = undefined
            }
            throw new Error("LOGINOM_CONNECTION_NOT_READY")
          }
          const requestID = data.id
          const stepProgress = "stepProgress" in input && input.stepProgress === true
          if (writes && write) {
            await service.verifyAcceptedWrite(write, runtime)
            if (packageAborted()) throw Error("LOGINOM_RUN_ABORTED")
            if (!resumingWrite) await writes.dispatch(write)
            if (state.closed || run.released || run.packagePreparation?.signal.aborted ||
              (preparation?.waited && Date.now() >= preparation.deadline) || !service.hasRuntime(lease.generation, run.chat)) {
              if (!resumingWrite && write.status !== "unknown") await writes.finish(write, "not_applied")
              throw Error("LOGINOM_WRITE_NOT_DISPATCHED")
            }
          }
          dispatched = true
          const graph = graphStep(run.chat, run.scope!.taskMessageID, lease.generation)
          const reopensWorkflow =
            input.name === prepareTool.name && packageArtifact === undefined &&
            typeof callArgs === "object" && callArgs !== null && "intent" in callArgs &&
            (callArgs.intent === "open_package" || callArgs.intent === "existing_workflow")
          const opensSavedPackage = reopensWorkflow && callArgs.intent === "open_package"
          const readCall = isReadCall({ name: input.name, arguments: callArgs, packageArtifact })
          // A lost write reply can leave agent changes in the graph.
          if (!readCall) graph.invalidateComparison()
          let observedBefore: unknown
          run.browserRuntime = runtime
          const result = await runtime.request(
            "call",
            {
              name: input.name,
              arguments: remaining === undefined ? callArgs : { ...(callArgs as object), timeout_ms: remaining },
              ...(graph.readBefore ? { graphBefore: true } : {}),
              ...(packageArtifact ? { packageArtifact } : {}),
              ...(input.name === "dock_node_apply" && "scanReceipt" in input ? { scanReceipt: input.scanReceipt } : {}),
              ...(input.name === "dock_action_run" && "keptResults" in input ? { keptResults: input.keptResults } : {}),
              ...(stepProgress ? { stepProgress: true } : {}),
              ...(invocation ? { invocation } : {}),
              ...(write ? { writeReceipt: {
                ...write.receipt,
                ...(write.effect === "save" && { saveProof: { id: write.id, path: write.baseline.packagePath } }),
                ...(write.operation === "dock_prepare" && write.copyRetryKey && {
                  copyWriteID: write.id,
                  // D41: a new agent copy must not take a path that an unresolved write still holds.
                  reservedCopyPaths: writes?.reservedPaths(write.server, write.id) ?? [],
                }),
              } } : {}),
              ...(approvedReadExports ? { approvedReadExports } : {}),
              ...(!write && writes?.pending(run.chat).length ? { reportOwner: true } : {}),
            },
            runtimeCallTimeout(input.name, "args" in input ? input.args : undefined) + 15_000,
            stepProgress || graph.readBefore
              ? (progress) => {
                  if (progress && typeof progress === "object" && "graphBefore" in progress) {
                    observedBefore = progress.graphBefore
                    // A reopen needs the resulting saved workflow before edits can be attributed.
                    const manualEdits = stepProgress && !reopensWorkflow ? graph.edits(observedBefore) : undefined
                    if (manualEdits) {
                      reply({ id: requestID, progress: { loginomFields: { manualEdits, verificationStale: true } } })
                    }
                    return
                  }
                  if (stepProgress) reply({
                    id: requestID,
                    progress: progress && typeof progress === "object" && "upload" in progress
                      ? { upload: progress.upload, generation: lease.generation }
                      : progress,
                  })
                }
              : undefined,
          )
          if (
            !result ||
            typeof result !== "object" ||
            !("recoveryPending" in result) ||
            typeof result.recoveryPending !== "boolean" ||
            ("prepared" in result && typeof result.prepared !== "boolean") ||
            ("readCleanupPending" in result && typeof result.readCleanupPending !== "boolean") ||
            !("result" in result)
          )
            throw new Error("LOGINOM_REPLY_INVALID")
          if (writes) {
            const step = Schema.is(StepReply)(result.result) ? result.result._meta.loginomFields : undefined
            const verdict = step && stepWriteVerdict(step.step, step.step.outcome === "not_applied" || step.step.retryAvailable)
            if (write && !result.recoveryPending) {
              if (resumingWrite && write.operation === browserRecoveryToolName) {
                // A successful gesture is not proof of recovery. A stop, a lost reply or missing proof
                // keeps the write uncertain even if the browser has already dropped its lease.
                if (browserAction === "finish" && "activeWork" in result && result.activeWork === false &&
                  "writeVerdict" in result && result.writeVerdict === "applied" &&
                  Schema.is(BrowserReturn)(result.result) && result.result.structuredContent.operation_id === run.recovery)
                  await writes.finish(write, "applied")
              } else if (stepWrite) {
                if (step && step.operationId === stepId && verdict && (verdict !== "released" || write.effect === "node")) {
                  await writes.finish(write, verdict, step.step)
                } else if (!step && write.status !== "unknown" && "writeVerdict" in result && result.writeVerdict === "not_applied") {
                  // A resumed record still needs proof of its earlier dispatch.
                  await writes.finish(write, "not_applied")
                }
              } else if ("writeVerdict" in result && (result.writeVerdict === "applied"
                // A resumed record still needs proof of its earlier dispatch; a refused resume proves nothing.
                || result.writeVerdict === "not_applied" && !resumingWrite && (!write.copyRetryKey || write.status !== "unknown")))
                await writes.finish(write, result.writeVerdict)
            }
            // Whatever tool learned how the step ended, its record settles with that answer.
            const checked = (input.name === "dock_operation_inspect" || input.name === "dock_operation_recover")
              && step?.operationId === requestedOperationId
            if (!write && (input.name === "dock_node_wait" || checked) && step && verdict && !result.recoveryPending) {
              const entry = writes.find(run.chat, undefined, step.operationId)
              if (entry?.status === "unknown" && entry.receipt.fresh && entry.generation === lease.generation &&
                (verdict !== "released" || entry.effect === "node") &&
                "writeOwner" in result && result.writeOwner === entry.receipt.owner && writes.reserveCheck(entry)) {
                try { await writes.finish(entry, verdict, step.step) }
                finally { writes.release(entry) }
              }
            }
            const readID = !write && !step && !result.recoveryPending &&
              (input.name === "dock_node_wait" || input.name === "dock_operation_inspect" ||
                input.name === "dock_artifact_delivery_status") ? requestedOperationId : undefined
            const read = readID ? writes.find(run.chat, undefined, readID) : undefined
            // An upload over 16 MiB replies while it still runs; the retained status of the same job settles its write.
            const settles = input.name === "dock_artifact_delivery_status" ? "dock_artifact_deliver" : "dock_node_read"
            const readVerdict = read?.operation === settles ? executedReadVerdict(result.result, readID) : undefined
            if (read && readVerdict && read.status === "unknown" && read.receipt.fresh && read.generation === lease.generation &&
              "writeOwner" in result && result.writeOwner === read.receipt.owner && writes.reserveCheck(read)) {
              try { await writes.finish(read, readVerdict) }
              finally { writes.release(read) }
            }
          }
          const recoveryRequired = result.recoveryPending && !("activeWork" in result && result.activeWork === true)
          if (recoveryRequired && !writes) await abandon(run)
          const readCleanupPending = "readCleanupPending" in result && result.readCleanupPending === true
          if (recoveryRequired || readCleanupPending)
            service.markRuntimeStale(run.chat, readCleanupPending ? "read-cleanup" : writes ? "unresolved-step" : "uncertain")
          else if (writes && !result.recoveryPending) service.stepSettled(run.chat)
          if (!writes && result.recoveryPending === false) {
            // Only this owner and runtime can prove completion of its prior async work.
            // Keep records durable across wait timeouts; a restart recovers them.
            for (const id of run.active) await service.journal.settle(id, true)
            run.active.clear()
            if (!service.journal.pending().length) {
              lease.reconciled()
              service.recoveries.delete(run.chat)
            }
          }
          if (isBrowserRecoveryTool(input.name)) {
            run.recovery = recoveryPhase(result.result, run.recovery)
            if (!run.recovery) run.recoveryWrite = undefined
            if (browserAction === "start" && write && run.recovery && run.recovery === write.receipt.operationID &&
              result.recoveryPending && "activeWork" in result && result.activeWork === true &&
              "writeVerdict" in result && result.writeVerdict === "applied")
              run.recoveryWrite = write.id
          }
          // Loginom ended the session of this window and its step is closed: the next call opens a new one.
          if ("workspaceLost" in result && result.workspaceLost === true) {
            service.markRuntimeStale(run.chat)
            await service.retireRuntime(run.chat)
          }
          const graphAfter = !result.recoveryPending && "graphAfter" in result ? result.graphAfter : undefined
          const graphBefore = observedBefore ?? (reopensWorkflow && !opensSavedPackage ? graphAfter : undefined)
          const pendingEdits = graph.settle(graphBefore, graphAfter, {
            openedSavedPackage: opensSavedPackage,
            stableRead: readCall && !reopensWorkflow && !result.recoveryPending,
          })
          const candidate = input.name === prepareTool.name && "packagePath" in result
            ? { sessionID: run.sessionID, packagePath: result.packagePath }
            : undefined
          const packageAccess = Schema.is(PackageRecheck)(candidate)
            ? await service.packageAccess(candidate, { chat: run.chat, generation: lease.generation }).catch(() => undefined)
            : undefined
          const compares = "packageCopyReview" in result
          const packageReview = compares
            ? await import("./package-review-project")
              .then(({ projectPackageReview }) => projectPackageReview(result.packageCopyReview, true))
              .catch(() => undefined)
            : undefined
          let body = result.result
          if (Schema.is(DockReply)(body)) {
            const operationRef = write && writes?.find(run.chat, write.id)?.status === "unknown"
              ? writeOperationRef(write.id)
              : undefined
            // Only the Host can attach the reference to its durable write record.
            if (operationRef || body._meta && "loginomOperationRef" in body._meta) {
              const { loginomOperationRef: _, ...meta } = body._meta ?? {}
              body = { ...body, _meta: { ...meta, ...(operationRef && { loginomOperationRef: operationRef }) } }
            }
          }
          if (input.name === prepareTool.name && "prepared" in result && result.prepared === true &&
            !result.recoveryPending && Schema.is(DockReply)(body) &&
            loginomResultState(body) === "completed" && service.takeWindowRestart(run.chat))
            body = { ...body, _meta: { ...body._meta, loginomWindowRestarted: true } }
          const manualEdits =
            pendingEdits && Schema.is(DockReply)(body) && loginomResultState(body) !== "failed" &&
            (Schema.is(LoginomReceiptIdentity)(body._meta?.loginom) ||
              Schema.is(StepFields)(body._meta?.loginomFields) ||
              loginomReceiptId(body))
              ? pendingEdits
              : undefined
          if ((packageAccess || manualEdits || compares) && body && typeof body === "object") {
            const meta = "_meta" in body && body._meta && typeof body._meta === "object" ? body._meta : {}
            const fields =
              "loginomFields" in meta && meta.loginomFields && typeof meta.loginomFields === "object"
                ? meta.loginomFields
                : {}
            const enriched = {
              ...body,
              _meta: {
                ...meta,
                // An unchanged copy has no card, but the agent must not take «compared and equal» for «not compared».
                ...(packageReview?.edits.length ? { packageCopyReview: packageReview } : {}),
                ...(packageReview?.edits.length === 0 ? { packageCopyUnchanged: true } : {}),
                ...(compares && !packageReview ? { loginomCopyReviewSkipped: "unreadable" } : {}),
                loginomFields: {
                  ...fields,
                  ...(packageAccess ? { packageAccess } : {}),
                  ...(manualEdits ? { manualEdits, verificationStale: true } : {}),
                },
              },
            }
            reply({ id: data.id, result: enriched }, lease.generation)
            if (manualEdits) graph.delivered()
            return
          }
          reply({ id: data.id, result: body }, lease.generation)
        } catch (error) {
          if (error instanceof Error && error.message === "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED") {
            service.markSampleCleanupPending(lease.generation, run.chat)
            // A delivery resume refused before it ran proves nothing about the original upload.
            if (writes && write && !(resumingWrite && write.operation === "dock_artifact_deliver")) await writes.finish(write, "not_applied")
            if (recovery.id) {
              await service.journal.settle(recovery.id, true)
              run.active.delete(recovery.id)
            }
            throw error
          }
          if (writes && dispatched && write) {
            if (write.id === run.recoveryWrite) run.recoveryWrite = undefined
            service.markRuntimeStale(run.chat)
            throw uncertainCall(stepId ?? (copyPreparation ? write.receipt.operationID ?? undefined : undefined), write.id, true)
          }
          if (error instanceof Error && error.message === "LOGINOM_RUNTIME_UNAVAILABLE") throw error
          // The window died before this call reached it. A call about an earlier step names that step: its outcome is lost.
          if (writes && error instanceof Error && error.message === "LOGINOM_RUNTIME_DISCONNECTED") {
            const earlier = requestedOperationId && writes.find(run.chat, undefined, requestedOperationId)
            throw uncertainCall(earlier ? requestedOperationId : undefined, undefined, true)
          }
          // A journal write failure precedes runtime dispatch and cannot establish
          // an uncertain external operation without an admitted journal identity.
          if (!recovery.id) throw hostException(error)
          if (stepId && dispatched) {
            lostStepReplies.set(run.chat, {
              operationId: stepId, generation: lease.generation, journalIds: [...run.active],
              effect: input.name === "dock_action_run" ? "save" : "node",
            })
          }
          await abandon(run)
          service.markRuntimeStale(run.chat)
          if (stepId && dispatched) throw uncertainCall(stepId)
          throw new Error("LOGINOM_CALL_UNCERTAIN")
        } finally {
          run.browserRuntime = undefined
          if (write) writes?.release(write)
        }
      } finally {
        releaseBrowser?.()
        if (data.method === "call" || referenceCall) {
          run.dispatching = false
          run.packagePreparation = undefined
        }
        if (browserCall || referenceCall) run.browserDispatching = false
        run.calls--
        if (run.released && !run.calls) {
          await release(input.run, run)
        }
      }
    } catch (error) {
      reply({ id: data.id, ...hostFailure(error) }, runs.get(input.run)?.lease?.generation)
    }
  }
  port.on("message", ({ data }) => {
    const work = handle(data)
    pending.add(work)
    void work
      .finally(() => pending.delete(work))
      .catch(() => {
        void stop().catch(() => undefined)
      })
  })
  function stop() {
    if (state.stopping) return state.stopping
    state.closed = true
    runs.forEach((run) => {
      run.released = true
      run.packagePreparation?.abort()
      run.packageInspectController?.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
      run.dashboardController?.abort()
      run.cancelPackageCopy?.()
    })
    // In-flight operations retain their leases until their finally handlers run.
    state.stopping = Promise.all([...pending]).then(async () => {
      for (const [id, run] of runs) await release(id, run)
    })
    return state.stopping
  }
  port.on("close", () => {
    void stop().catch(() => undefined)
  })
  port.start()
  return {
    async close() {
      await stop()
    },
  }
}

// Recovery replies report the lease phase; an ordinary browser action reply has none.
function recoveryPhase(result: unknown, current: string | undefined) {
  if (!result || typeof result !== "object" || !("structuredContent" in result)) return current
  const value = result.structuredContent
  if (!value || typeof value !== "object" || !("phase" in value) || typeof value.phase !== "string") return current
  if (!["handoff", "browser", "verify"].includes(value.phase)) return undefined
  return "operation_id" in value && typeof value.operation_id === "string" ? value.operation_id : current
}

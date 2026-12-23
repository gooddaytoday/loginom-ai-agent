import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { isAbsolute } from "node:path"
import { Option, Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import { Loginom } from "./loginom"
import { createLoginomHost } from "./host"
import { chatId, loginomHostPort, type HostPort } from "./host-port"
import { cliCredentials } from "./connection/cli-credentials"
import { hostFailure } from "./errors"
import { DashboardRead } from "./dashboard"
import { PackageSchemaSession } from "./package-schema"
import { ReadFolder, StoredPackage } from "./package-folder"
import { ReadReferences } from "./package-references-contract"
import { UploadInput } from "./package-upload"
import { WindowChat, WindowPlacement } from "./browser-window"
import { WindowIdentity } from "./window-identity"
import { WindowPanel } from "./windows"
import { writeStep, type WriteRecord } from "./connection/write-outcomes"
import { type WriteCallRef, ResumeWriteCheck, StepOperationId, WriteOutcomeAccept, WriteOutcomeClear, WriteOutcomeInput, WriteOutcomeResult } from "./step-state"
import { PackageRecheck, PackageViewRequest } from "./package-access"
import { PackageQuitAttempt, PreparePackageQuit } from "./package-quit"

declare const LOGINOM_AI_AGENT_CON08_TEST_BUILD: boolean | undefined

if (!process.send) throw new Error("LOGINOM_PRIVATE_IPC_REQUIRED")

const events = new EventEmitter()
const operations = new Set<Promise<void>>()
const cancellable = new Map<string, AbortController>()
const stopped = Promise.withResolvers<void>()
const state: {
  starting?: Promise<void>
  host?: Awaited<ReturnType<typeof createLoginomHost>>
  port?: ReturnType<typeof loginomHostPort>
  stopping?: Promise<void>
  preparingClose: boolean
  closed: boolean
  setupVerified: boolean
} = { preparingClose: false, closed: false, setupVerified: false }
const port: HostPort = {
  postMessage: (value) => reply(value),
  on: (event, listener) => {
    events.on(event, listener)
  },
  start() {},
}
const candidate = Schema.decodeUnknownOption(Loginom.Candidate)
const save = Schema.decodeUnknownOption(Loginom.Save)
const turn = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String, session: Schema.NonEmptyString, active: Schema.Boolean }),
)
const cancel = Schema.decodeUnknownOption(Loginom.Cancel)
const recover = Schema.decodeUnknownOption(Loginom.AcknowledgeRecovery)
const PanelRequest = Schema.Struct({ sessionID: Schema.NonEmptyString, panel: WindowPanel })

process.on("message", (message: unknown) => {
  if (message && typeof message === "object" && "cancel" in message && typeof message.cancel === "string") {
    cancellable.get(message.cancel)?.abort()
    return
  }
  const operation = dispatch(message)
  operations.add(operation)
  void operation
    .finally(() => operations.delete(operation))
    .catch(() => {
      process.exitCode = 1
    })
})
process.on("disconnect", () => {
  void stop().catch(() => {
    process.exitCode = 1
  })
})
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
  process.on(signal, () => {
    void stop()
      .finally(() => {
        if (process.connected) process.disconnect()
      })
      .catch(() => {
        process.exitCode = 1
      })
  })

async function dispatch(message: unknown) {
  if (
    !message ||
    typeof message !== "object" ||
    !("id" in message) ||
    typeof message.id !== "string" ||
    !("method" in message) ||
    typeof message.method !== "string"
  )
    return
  const input = "input" in message ? message.input : undefined
  try {
    if (message.method === "close") {
      // Close is also valid after a rejected or still pending start. Exclude
      // this close request from its own drain.
      state.preparingClose = true
      const prepared = state.host?.preparePackageViewShutdown() ?? true
      const finish = async (ready: boolean) => {
        if (ready === false) {
          state.preparingClose = false
          reply({ id: message.id, result: { closed: false, packageViewBlocked: true } })
          return
        }
        await stop()
        reply({ id: message.id, result: { closed: true } }, true)
      }
      const closing = prepared === true ? finish(true) : prepared.then(finish)
      void closing.catch(() => reply({ id: message.id, error: "LOGINOM_HOST_CLEANUP_FAILED" }, true))
      return
    }
    if (state.preparingClose || state.closed) throw new Error("LOGINOM_HOST_CLOSED")
    if (message.method === "start") {
      if (state.starting || state.host) throw new Error("LOGINOM_HANDSHAKE_INVALID")
      if (
        !input ||
        typeof input !== "object" ||
        !("protocol" in input) ||
        input.protocol !== 1 ||
        !("root" in input) ||
        typeof input.root !== "string" ||
        !isAbsolute(input.root) ||
        !("resources" in input) ||
        typeof input.resources !== "string" ||
        !isAbsolute(input.resources) ||
        !("headless" in input) ||
        typeof input.headless !== "boolean" ||
        ("desktopWindow" in input && typeof input.desktopWindow !== "boolean") ||
        ("resourceVersion" in input && typeof input.resourceVersion !== "string") ||
        ("strictRecovery" in input && typeof input.strictRecovery !== "boolean") ||
        ("desktopWriteOutcomes" in input && typeof input.desktopWriteOutcomes !== "boolean") ||
        ("closeSavedPackageOnShutdown" in input && typeof input.closeSavedPackageOnShutdown !== "boolean") ||
        ("browserRecovery" in input && typeof input.browserRecovery !== "boolean")
      )
        throw new Error("LOGINOM_HANDSHAKE_INVALID")
      const fixture =
        typeof LOGINOM_AI_AGENT_CON08_TEST_BUILD !== "undefined" && LOGINOM_AI_AGENT_CON08_TEST_BUILD
          ? await import("./connection/con08-fixture")
          : undefined
      const options: Parameters<typeof createLoginomHost>[0] = {
        root: input.root,
        resources: input.resources,
        headless: input.headless,
        desktopWindow: "desktopWindow" in input && input.desktopWindow === true,
        preflightHeadless: input.headless,
        resourceVersion:
          "resourceVersion" in input && typeof input.resourceVersion === "string" ? input.resourceVersion : undefined,
        strictRecovery: "strictRecovery" in input && input.strictRecovery === true,
        desktopWriteOutcomes: "desktopWriteOutcomes" in input && input.desktopWriteOutcomes === true,
        closeSavedPackageOnShutdown:
          "closeSavedPackageOnShutdown" in input && input.closeSavedPackageOnShutdown === true,
        browserRecovery: "browserRecovery" in input && input.browserRecovery === true,
        codec: cliCredentials(process.platform, {
          root: input.root,
          resources: input.resources,
          desktop: process.env.LOGINOM_AI_AGENT_SERVICE_IDENTITY === "desktop",
        }),
        environment: process.env,
        checkKnowledge: fixture?.knowledgeAuthFixture(input.root),
        prepareConnectionSwitch: fixture?.connectionSwitchFixture(input.root),
        onConnectionApplication: (outcome, data) => reply({ event: `connection.${outcome}`, data }),
      }
      state.starting = createLoginomHost(options).then(async (host) => {
        state.host = host
        state.port = loginomHostPort(port, host)
        events.once("close", host.onWindowsChanged(() => reply({ event: "windows.changed" })))
        events.once("close", host.onWindowPanel((sessionID, action) => reply({ event: "window.panel", data: { sessionID, action } })))
        await host.settled()
      })
      await state.starting
      if (state.closed) throw new Error("LOGINOM_HOST_CLOSED")
      reply({ id: message.id, result: { protocol: 1, ready: true, pid: process.pid } })
      return
    }
    if (!state.host) throw new Error("LOGINOM_HOST_NOT_READY")
    if (message.method === "connection.probe") {
      const controller = new AbortController()
      cancellable.set(message.id, controller)
      try {
        reply({ id: message.id, result: await state.host.probe(controller.signal) })
      } finally {
        cancellable.delete(message.id)
      }
      return
    }
    if (message.method === "package.recheck") {
      const result = await state.host.packageAccess(Schema.decodeUnknownSync(PackageRecheck)(input))
      reply({ id: message.id, result })
      return
    }
    if (message.method === "window.place") {
      reply({ id: message.id, result: await state.host.placeWindow(Schema.decodeUnknownSync(WindowPlacement)(input)) })
      return
    }
    if (message.method === "window.show") {
      const target = Schema.decodeUnknownSync(WindowChat)(input)
      reply({ id: message.id, result: await state.host.showWindow(target.sessionID, target.identity) })
      return
    }
    if (message.method === "window.panel") {
      const { sessionID, panel } = Schema.decodeUnknownSync(PanelRequest)(input)
      reply({ id: message.id, result: await state.host.windowPanel(sessionID, panel) })
      return
    }
    if (message.method === "window.openPackage") {
      const { generation, path } = Schema.decodeUnknownSync(PackageViewRequest)(input)
      reply({ id: message.id, result: await state.host.openPackageView(generation, path) })
      return
    }
    if (message.method === "dashboard.read") {
      const result = await state.host.readDashboard(Schema.decodeUnknownSync(DashboardRead)(input))
      reply({ id: message.id, result })
      return
    }
    if (message.method === "package.schema") {
      const { sessionID, target } = Schema.decodeUnknownSync(PackageSchemaSession)(input)
      reply({ id: message.id, result: await state.host.packageSchema(sessionID, target) })
      return
    }
    if (message.method === "package.state") {
      if (!input || typeof input !== "object" || !("sessionID" in input) || typeof input.sessionID !== "string")
        throw new Error("LOGINOM_INPUT_INVALID")
      const result = await state.host.packageState(input.sessionID)
      reply({ id: message.id, result })
      return
    }
    if (message.method === "package.inventory") {
      if (!Array.isArray(input) || !input.every((sessionID): sessionID is string => typeof sessionID === "string"))
        throw new Error("LOGINOM_INPUT_INVALID")
      reply({ id: message.id, result: await state.host.packageInventory(input) })
      return
    }
    if (message.method === "package.quit.prepare") {
      const request = Schema.decodeUnknownSync(Schema.Union([PackageQuitAttempt, PreparePackageQuit]))(input)
      const prepared = typeof request === "string"
        ? await state.host.preparePackageQuit(request)
        : await state.host.preparePackageQuit(request.attempt, request.uncheckedSessions)
      reply({ id: message.id, result: prepared })
      return
    }
    if (message.method === "package.quit.release") {
      const attempt = Schema.decodeUnknownSync(PackageQuitAttempt)(input)
      reply({ id: message.id, result: await state.host.releasePackageQuit(attempt) })
      return
    }
    if (message.method === "package.action") {
      if (!input || typeof input !== "object" || !("sessionID" in input) || typeof input.sessionID !== "string"
        || !("path" in input) || (input.path !== null && typeof input.path !== "string")
        || !("decision" in input) || (input.decision !== "save" && input.decision !== "discard" && input.decision !== "clean")
        || !("close" in input) || typeof input.close !== "boolean"
        || ("targetId" in input && input.targetId !== undefined && typeof input.targetId !== "string")) throw new Error("LOGINOM_INPUT_INVALID")
      reply({ id: message.id, result: await state.host.packageAction({
        sessionID: input.sessionID, decision: input.decision, path: input.path, close: input.close,
        targetId: "targetId" in input && typeof input.targetId === "string" ? input.targetId : undefined,
        identity: "identity" in input && input.identity !== undefined
          ? Schema.decodeUnknownSync(WindowIdentity)(input.identity)
          : undefined,
      }) })
      return
    }
    if (message.method === "packages.list" || message.method === "packages.upload" || message.method === "packages.schema" ||
        message.method === "packages.variables" || message.method === "packages.references") {
      const host = state.host
      const method = message.method
      const run = method === "packages.list"
        ? Schema.is(ReadFolder)(input) && ((signal: AbortSignal) => host.readPackageFolders(input, signal))
        : method === "packages.upload"
          ? Schema.is(UploadInput)(input) && ((signal: AbortSignal) => host.uploadPackage(input, signal))
          : method === "packages.references"
            ? Schema.is(ReadReferences)(input) && ((signal: AbortSignal) => host.readPackageReferences(input, signal))
            : Schema.is(StoredPackage)(input) && ((signal: AbortSignal) => method === "packages.schema"
                ? host.storedPackageSchema(input, signal)
                : host.storedPackageVariables(input, signal))
      if (!run) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
      const controller = new AbortController()
      cancellable.set(message.id, controller)
      try {
        const result = await run(controller.signal)
        reply({ id: message.id, result })
      } finally {
        cancellable.delete(message.id)
      }
      return
    }
    if (message.method === "loginom.write-outcome.check" || message.method === "loginom.write-outcome.accept" ||
        message.method === "loginom.write-outcome.clear" ||
        message.method === "loginom.write-outcome.checkBeforeContinue" || message.method === "loginom.write-outcome.acceptedCalls") {
      const host = state.host
      const controller = new AbortController()
      cancellable.set(message.id, controller)
      try {
        if (message.method === "loginom.write-outcome.check") {
          const value = Schema.decodeUnknownSync(WriteOutcomeInput)(input)
          return reply({ id: message.id, result: await checkWriteOutcome(host, value, controller.signal) })
        }
        if (message.method === "loginom.write-outcome.accept") {
          const value = Schema.decodeUnknownSync(WriteOutcomeAccept)(input)
          return reply({ id: message.id, result: await checkWriteOutcome(host, value, controller.signal, true, value.conflict) })
        }
        if (message.method === "loginom.write-outcome.clear") {
          const value = Schema.decodeUnknownSync(WriteOutcomeClear)(input)
          return reply({ id: message.id, result: await clearWriteOutcome(host, value) })
        }
        const { sessionID } = Schema.decodeUnknownSync(ResumeWriteCheck)(input)
        const journal = host.writes
        const chat = createHash("sha256").update(sessionID).digest("hex")
        const acceptedCalls = () => journal?.acceptedCalls(chat).map((call) => ({ sessionID, ...call })) ?? []
        if (message.method === "loginom.write-outcome.acceptedCalls") {
          const confirmed = journal?.confirmedAcceptances(chat)
          return reply({ id: message.id, result: {
            acceptedCalls: acceptedCalls(),
            ...(confirmed?.length && { confirmedAcceptances: confirmed }),
          } })
        }
        if (!journal) return reply({ id: message.id, result: { ready: false } })
        for (const entry of journal.unsettled(chat)) {
          await checkWriteOutcome(host, { sessionID, writeID: entry.id }, controller.signal)
        }
        controller.signal.throwIfAborted()
        const unsettled = journal.unsettled(chat)
        const ready = unsettled.length === 0
        // Clearing the refusal after acceptance is safe only when this file was the sole blocker.
        const sole = unsettled.length === 1 ? unsettled[0] : undefined
        const blockingFile = sole && (sole.effect === "save" && sole.baseline.packagePath ||
          sole.operation === "dock_prepare" && sole.copyRetryKey)
          ? { messageID: sole.turn, callID: sole.call }
          : undefined
        const accepted = ready ? journal.resumeAcceptances(chat) : undefined
        const calls = ready ? acceptedCalls() : []
        reply({ id: message.id, result: {
          ready,
          ...(blockingFile && { blockingFile }),
          ...(accepted?.savedFile && { resolvedByUser: true }),
          ...(accepted?.packageCopy && { resolvedCopyByUser: true }),
          ...(calls.length && { acceptedCalls: calls }),
        } })
      } finally {
        cancellable.delete(message.id)
      }
      return
    }
    if (message.method === "work.recovery") {
      const { sessionID } = Schema.decodeUnknownSync(Schema.Struct({ sessionID: SessionID }))(input)
      reply({ id: message.id, result: { unsettledWork: await state.host.runRecovery(sessionID) } })
      return
    }
    if (!message.method.startsWith("connection.")) {
      if (message.method === "windows.list") reply({ id: message.id, result: await state.host.listWindows() })
      else events.emit("message", { data: message })
      return
    }
    if (message.method === "connection.settings.check") {
      const value = candidate(input)
      if (Option.isNone(value)) throw new Error("LOGINOM_CANDIDATE_INVALID")
      const controller = new AbortController()
      cancellable.set(message.id, controller)
      try {
        const result = await state.host.api.check(value.value, true, controller.signal)
        reply({ id: message.id, result })
      } finally {
        cancellable.delete(message.id)
      }
      return
    }
    const result = await management(message.method, input, state.host)
    reply({ id: message.id, result })
  } catch (error) {
    reply({ id: message.id, ...hostFailure(error) })
  }
}

async function checkWriteOutcome(
  host: Awaited<ReturnType<typeof createLoginomHost>>,
  input: typeof WriteOutcomeInput.Type,
  signal: AbortSignal,
  accept = false,
  conflict?: typeof WriteCallRef.Type,
): Promise<typeof WriteOutcomeResult.Type> {
  signal.throwIfAborted()
  const journal = host.writes
  const chat = createHash("sha256").update(input.sessionID).digest("hex")
  const entry = journal?.find(chat, input.writeID, input.operationId, input.callID)
  if (!journal || !entry) {
    // Only the card of a call the Host refused asks by its call ID. Other checks of another conversation learn nothing.
    const blockedBy = journal && !accept && input.callID !== undefined
      ? (await blockingWrites(host, chat, input.callID)).map((write) => ({ writeID: write.id, ...writeSubject(write) }))
      : []
    return { status: "unknown", ...(blockedBy.length && { blockedBy }) }
  }
  const operationId = entry.receipt.operationID
  const ref = { writeID: entry.id, ...(Schema.is(StepOperationId)(operationId) ? { operationId } : {}) }
  if (journal.active(entry)) return { ...ref, status: "unknown", step: writeStep("unknown"), ...writeSubject(entry) }
  if (conflict && entry.status !== "resolved_by_user") return { ...ref, status: "unknown" }
  const alreadyAccepted = conflict && entry.reacceptedCalls?.some((call) =>
    call.messageID === conflict.messageID && call.callID === conflict.callID)
  if ((!accept && entry.status !== "unknown") || alreadyAccepted) return {
    ...ref, status: entry.status, step: entry.step ?? writeStep(entry.status),
    ...(entry.status === "resolved_by_user" && { acceptAvailable: journal.canReaccept(entry) }),
    ...(entry.clearedByUser && { clearedByUser: true as const }),
  }
  const { observation, ...result } = await host.checkRecordedStep(entry, signal, accept, conflict)
  return { ...ref, ...result, ...(result.status === "unknown" && writeSubject(entry)) }
}

// The packages of a write and its start: what the user checks by hand before clearing it.
function writeSubject(entry: WriteRecord) {
  const packages = [...new Set([...entry.paths, ...(entry.baseline.packagePath ? [entry.baseline.packagePath] : [])])]
  return { packages, startedAt: entry.createdAt }
}

async function blockingWrites(host: Awaited<ReturnType<typeof createLoginomHost>>, chat: string, call?: string) {
  const server = await host.currentWriteServer()
  return server && host.writes ? host.writes.blockers(chat, server, call) : []
}

// Only the user's UI clears a write, after its confirmation: the conversation's own unknown write, or one of another
// conversation that blocks it on the current server. Nothing is read, so a lost runtime or file cannot fail it.
async function clearWriteOutcome(
  host: Awaited<ReturnType<typeof createLoginomHost>>,
  input: typeof WriteOutcomeClear.Type,
): Promise<typeof WriteOutcomeResult.Type> {
  const journal = host.writes
  const chat = createHash("sha256").update(input.sessionID).digest("hex")
  const own = journal?.find(chat, input.writeID)
  const entry = own ?? (journal && (await blockingWrites(host, chat)).find((write) => write.id === input.writeID))
  if (!journal || !entry) return { status: "unknown" }
  await journal.clear(entry)
  const current = journal.find(entry.chat, entry.id) ?? entry
  const operationId = current.receipt.operationID
  return {
    writeID: current.id,
    // Another conversation's operation ID comes from its tool input and stays there.
    ...(own && Schema.is(StepOperationId)(operationId) && { operationId }),
    status: current.status,
    step: current.step ?? writeStep(current.status),
    ...(current.clearedByUser && { clearedByUser: true as const }),
    ...writeSubject(current),
  }
}

async function management(method: string, input: unknown, host: Awaited<ReturnType<typeof createLoginomHost>>) {
  if (method === "connection.status") return host.api.status()
  if (method === "connection.read") return host.api.read()
  if (method === "connection.acknowledge-pending-notice") {
    const notice = Schema.decodeUnknownOption(Loginom.AcknowledgePendingNotice)(input)
    if (Option.isNone(notice)) throw Error("LOGINOM_INPUT_INVALID")
    return host.api.acknowledgePendingNotice(notice.value)
  }
  if (method === "connection.ready") {
    const before = await host.api.status()
    if (!before.generation) throw new Error("LOGINOM_CONFIG_REQUIRED")
    await Promise.race([
      host.catalog(before.generation),
      stopped.promise.then(() => {
        throw new Error("LOGINOM_HOST_CLOSED")
      }),
    ]).catch(() => {
      throw new Error(state.closed ? "LOGINOM_HOST_CLOSED" : "LOGINOM_CONNECTION_NOT_READY")
    })
    const after = await host.api.status()
    if (after.generation !== before.generation || after.state !== "ready")
      throw new Error("LOGINOM_CONNECTION_NOT_READY")
    return after
  }
  if (method === "connection.verify-resources") {
    state.setupVerified = false
    await host.verifyInstallationResources({ reusePrewarm: true }).catch((error: unknown) => {
      if (error instanceof Error && error.message === "LOGINOM_KNOWLEDGE_UNAVAILABLE") throw error
      throw new Error("LOGINOM_RUNTIME_START_FAILED")
    })
    state.setupVerified = true
    return { verified: true }
  }
  if (method === "connection.settings.turn") {
    const value = turn(input)
    if (Option.isNone(value)) throw new Error("LOGINOM_INPUT_INVALID")
    host.turn(value.value.id, chatId(value.value.session), value.value.active)
    return {}
  }
  if (method === "connection.check") {
    const value = candidate(input)
    if (Option.isNone(value)) throw new Error("LOGINOM_CANDIDATE_INVALID")
    return host.api.check(value.value)
  }
  if (method === "connection.save" || method === "connection.settings.save") {
    const value = save(input)
    if (Option.isNone(value)) throw new Error("LOGINOM_SAVE_INVALID")
    const settings = method === "connection.settings.save"
    if (!settings) {
      // CLI setup verifies resources explicitly before check mints its token.
      if (!state.setupVerified) throw new Error("LOGINOM_RUNTIME_START_FAILED")
      state.setupVerified = false
    }
    const saved = await host.api.save(value.value, settings)
    if (settings) return saved
    await host.settled()
    return host.api.status()
  }
  if (method === "connection.cancel-pending") {
    const value = cancel(input)
    if (Option.isNone(value)) throw new Error("LOGINOM_CANCEL_INVALID")
    return host.api.cancelPending(value.value)
  }
  if (method === "connection.recover") {
    const value = recover(input)
    if (Option.isNone(value)) throw new Error("LOGINOM_RECOVERY_INVALID")
    return host.api.acknowledgeRecovery(value.value)
  }
  throw new Error("LOGINOM_METHOD_INVALID")
}

function stop() {
  if (state.stopping) return state.stopping
  state.closed = true
  stopped.resolve()
  events.emit("close")
  state.host?.beginClose()
  state.stopping = (async () => {
    await state.starting?.catch(() => undefined)
    state.host?.beginClose()
    const cancellation = Promise.allSettled([state.host?.interruptAll()])
    const drained = await Promise.allSettled([...operations])
    const ports = await Promise.allSettled([state.port?.close()])
    const results = await Promise.allSettled([state.host?.close()])
    if ([...(await cancellation), ...drained, ...ports, ...results].some((result) => result.status === "rejected"))
      throw new Error("LOGINOM_HOST_CLEANUP_FAILED")
  })()
  return state.stopping
}

function reply(value: unknown, disconnect = false) {
  if (!process.connected) return
  process.send?.(value as object, (error) => {
    if (error) {
      void stop().catch(() => {
        process.exitCode = 1
      })
      return
    }
    if (disconnect && process.connected) process.disconnect()
  })
}

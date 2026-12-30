import { fork } from "node:child_process"
import { isAbsolute } from "node:path"
import { EventEmitter } from "node:events"
import { Option, Schema } from "effect"
import type { HostNetwork } from "./host"
import { Loginom } from "./loginom"
import { shortLoginShutdownTimeout } from "../../loginom-runtime/src/short-login-timeouts.mjs"
import { runtimeEnvironment, withoutConsole } from "./supervisor"
import { transport, type Port } from "./transport"
import { hostError } from "./errors"

const decodeApplication = Schema.decodeUnknownOption(Loginom.ConnectionApplication)

export class NodeHostStartupError extends Error {
  constructor(
    cause: unknown,
    readonly cleanupConfirmed: boolean,
    readonly cleanupError?: unknown,
  ) {
    super(
      cause instanceof Error && ["LOGINOM_HOST_TIMEOUT", "LOGINOM_ABSOLUTE_PATH_REQUIRED"].includes(cause.message)
        ? cause.message
        : hostError(cause),
      { cause },
    )
    this.name = "NodeHostStartupError"
  }
}

export async function launchNodeHost(
  input: {
    node: string
    entry: string
    root: string
    resources: string
    headless: boolean
    desktopWindow?: boolean
    environment?: NodeJS.ProcessEnv
    // The version that keys the resource verification cache; without it the Host reads the CLI artifact's manifest.
    resourceVersion?: string
    strictRecovery?: boolean
    desktopWriteOutcomes?: boolean
    closeSavedPackageOnShutdown?: boolean
    browserRecovery?: boolean
    // The service's network snapshot. `network.set` brings the later ones.
    network?: HostNetwork
    onConnectionApplication?: Loginom.ConnectionApplicationListener
  },
  timing: { start?: number; close?: number; terminate?: number; teardown?: number } = {},
) {
  if (![input.node, input.entry, input.root, input.resources].every(isAbsolute))
    throw new NodeHostStartupError(new Error("LOGINOM_ABSOLUTE_PATH_REQUIRED"), true)
  const source = input.environment ?? process.env
  const environment = runtimeEnvironment(source)
  const runCheckAckDir = source.LOGINOM_AI_AGENT_RUN_CHECK_ACK_DIR
  if (runCheckAckDir && isAbsolute(runCheckAckDir)) environment.LOGINOM_AI_AGENT_RUN_CHECK_ACK_DIR = runCheckAckDir
  if (process.platform === "linux" && source.LOGINOM_AI_AGENT_SERVICE_IDENTITY === "desktop") {
    environment.LOGINOM_AI_AGENT_SERVICE_IDENTITY = "desktop"
    environment.PATH = source.PATH
  }
  const child = (() => {
    try {
      return fork(input.entry, [], {
        execPath: input.node,
        execArgv: ["--use-system-ca"],
        env: environment,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        ...withoutConsole,
      })
    } catch (error) {
      throw new NodeHostStartupError(error, true)
    }
  })()
  const events = new EventEmitter()
  const state = {
    closed: false,
    spawned: child.pid !== undefined,
    noProcess: false,
    closing: undefined as Promise<void> | undefined,
  }
  child.once("spawn", () => {
    state.spawned = true
  })
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.once("exit", (code, signal) => {
      closePort()
      resolve({ code, signal })
    })
    child.on("error", () => {
      closePort()
      if (state.spawned || child.pid !== undefined) return
      state.noProcess = true
      resolve({ code: 1, signal: null })
    })
  })
  function closePort() {
    if (state.closed) return
    state.closed = true
    events.emit("close")
  }
  child.on("disconnect", closePort)
  child.on("message", (data: unknown) => {
    if (
      data &&
      typeof data === "object" &&
      "event" in data &&
      "data" in data &&
      (data.event === "connection.applied" || data.event === "connection.failed" || data.event === "connection.ready")
    ) {
      const event = decodeApplication(data.data)
      if (Option.isSome(event)) {
        const outcome = data.event === "connection.applied" ? "applied" : data.event === "connection.failed" ? "failed" : "ready"
        input.onConnectionApplication?.(outcome, event.value)
      }
      return
    }
    events.emit("message", { data })
  })
  const port: Port = {
    postMessage(value) {
      if (state.closed || !child.connected) throw new Error("LOGINOM_HOST_CLOSED")
      child.send(value as object, (error) => {
        if (error) closePort()
      })
    },
    on: (event, listener) => {
      events.on(event, listener)
    },
    onClose: (listener) => {
      if (state.closed) {
        listener()
        return
      }
      events.on("close", listener)
    },
    start() {},
  }
  const client = transport(port)
  let guardedLoginUsed = false
  function request(method: string, input: unknown, timeout?: number, signal?: AbortSignal) {
    if (method === "packages.list" || method === "packages.references" || method === "packages.upload" ||
        method === "packages.schema" || method === "connection.settings.check") guardedLoginUsed = true
    return client.request(method, input, timeout, undefined, undefined, signal)
  }
  function waitForExit(timeout: number) {
    return new Promise<Awaited<typeof exited> | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), Math.max(0, timeout))
      void exited.then((outcome) => {
        clearTimeout(timer)
        resolve(outcome)
      })
    })
  }
  function close() {
    if (state.closing) return state.closing
    state.closing = (async () => {
      // Cancelling transport can settle the caller before the worker finishes logout and exits.
      const gracefulTimeout = guardedLoginUsed ? shortLoginShutdownTimeout + 5000
        : input.closeSavedPackageOnShutdown === true ? 60_000 : 30_000
      const now = Date.now()
      const deadline = now + (timing.teardown ?? (gracefulTimeout + 30_000))
      const gracefulDeadline = Math.min(deadline, now + (timing.close ?? gracefulTimeout))
      const result = await client
        .request("close", {}, Math.max(0, gracefulDeadline - Date.now()))
        .catch(() => undefined)
      if (result && typeof result === "object" && "packageViewBlocked" in result && result.packageViewBlocked === true) {
        state.closing = undefined
        throw Error("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
      }
      try {
        const graceful = await waitForExit(gracefulDeadline - Date.now())
        if (state.noProcess) return
        const outcome =
          graceful ??
          (await (async () => {
            await Promise.resolve()
              .then(() => child.kill("SIGTERM"))
              .catch(() => false)
            const terminated = await waitForExit(Math.min(timing.terminate ?? 5000, deadline - Date.now()))
            if (terminated) return terminated
            await Promise.resolve()
              .then(() => child.kill("SIGKILL"))
              .catch(() => false)
            return waitForExit(deadline - Date.now())
          })())
        // Exit after a signal bounds teardown but cannot certify resource cleanup.
        if (
          !graceful ||
          !result ||
          typeof result !== "object" ||
          !("closed" in result) ||
          result.closed !== true ||
          !outcome ||
          outcome.code !== 0 ||
          outcome.signal
        )
          throw new Error("LOGINOM_HOST_CLEANUP_FAILED")
      } finally {
        client.close()
      }
    })()
    return state.closing
  }
  await client
    .request(
      "start",
      {
        protocol: 1,
        root: input.root,
        resources: input.resources,
        headless: input.headless,
        ...(input.desktopWindow !== undefined ? { desktopWindow: input.desktopWindow } : {}),
        ...(input.resourceVersion !== undefined ? { resourceVersion: input.resourceVersion } : {}),
        ...(input.strictRecovery !== undefined ? { strictRecovery: input.strictRecovery } : {}),
        ...(input.desktopWriteOutcomes !== undefined ? { desktopWriteOutcomes: input.desktopWriteOutcomes } : {}),
        ...(input.closeSavedPackageOnShutdown !== undefined
          ? { closeSavedPackageOnShutdown: input.closeSavedPackageOnShutdown }
          : {}),
        ...(input.browserRecovery !== undefined ? { browserRecovery: input.browserRecovery } : {}),
        ...(input.network !== undefined ? { network: input.network } : {}),
      },
      // Restored startup acknowledges local activation independently of the Help catalog.
      // Preserve the bounded private-host budget; explicit Help preflight is a separate request.
      timing.start ?? 180_000,
    )
    .then((ready) => {
      if (
        !ready ||
        typeof ready !== "object" ||
        !("protocol" in ready) ||
        ready.protocol !== 1 ||
        !("ready" in ready) ||
        ready.ready !== true ||
        !("pid" in ready) ||
        ready.pid !== child.pid
      )
        throw new Error("LOGINOM_HANDSHAKE_INVALID")
    })
    .catch(async (error: unknown) => {
      const cleanup = await close().then(
        () => undefined,
        (failure: unknown) => failure,
      )
      throw new NodeHostStartupError(error, cleanup === undefined, cleanup)
    })
  return {
    port,
    exited,
    request,
    get alive() {
      return !state.closed
    },
    close,
  }
}

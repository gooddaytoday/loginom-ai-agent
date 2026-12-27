import { randomUUID } from "node:crypto"
import { Option, Schema } from "effect"
import { Loginom } from "@opencode-ai/schema/loginom"
import { Product } from "@loginom-ai-agent/product"
import { connectionStore, type ActiveConnection } from "./connection-store"
import type { recoveryStore } from "./recovery-store"

export type RuntimeHandle = { close(): Promise<void>; reset?(): Promise<void>; ready?: Promise<void> }
export type ConnectionRuntime = {
  check(candidate: ActiveConnection, signal?: AbortSignal): Promise<void | Loginom.BrowserStatus>
  prepare(candidate: ActiveConnection): Promise<RuntimeHandle>
}
const decodeCandidate = Schema.decodeUnknownOption(Loginom.Candidate)

export async function connectionService(
  store: ReturnType<typeof connectionStore>,
  runtime: ConnectionRuntime,
  recovery?: Pick<Awaited<ReturnType<typeof recoveryStore>>, "pending" | "acknowledge">,
) {
  // Both Desktop and CLI cross this boundary before preparing any runtime.
  await store.initialize()
  const state: {
    active?: ActiveConnection
    handle?: RuntimeHandle
    revision: number
    generation: number
    setupRequired?: true
    pending?: ActiveConnection
    pendingRejected?: boolean
    browser: Loginom.BrowserStatus
    pendingBrowser?: Loginom.BrowserStatus
    phase: Loginom.View["state"]
    readiness: "starting" | "ready" | "recoverable-error"
    loading?: Promise<void>
    applying?: Promise<void>
    cancelling?: Promise<void>
    failure?: string
    writing?: boolean
    closing?: boolean
    recovering?: Promise<void>
    checkCleanupFailed?: boolean
  } = { revision: 0, generation: 0, phase: "unconfigured", readiness: "starting", browser: { state: "unknown" } }
  const validations = new Map<
    string,
    {
      candidate: ActiveConnection
      browser: Loginom.BrowserStatus
      expiresAt: number
      timer: ReturnType<typeof setTimeout>
    }
  >()
  const leases = new Map<string, { generation: number; recovery: boolean; active: boolean }>()
  const checks = new Map<AbortController, Promise<void | Loginom.BrowserStatus>>()
  function loadProfile() {
    if (state.loading) return state.loading
    state.loading = (async () => ({
      active: await store.read(),
      pending: await store.pending(),
      latest: await store.latestGeneration(),
    }))()
      .then(
        ({ active, pending, latest }) => {
          if (state.closing) return
          state.failure = undefined
          state.active = active
          state.setupRequired = active ? undefined : true
          state.pending = pending && pending.generation > (active?.generation ?? 0) ? pending : undefined
          state.revision = state.pending?.revision ?? active?.revision ?? 0
          state.generation = Math.max(active?.generation ?? 0, pending?.generation ?? 0, latest)
          state.phase = active ? "starting" : "unconfigured"
          if (!active) return progress()
          state.applying = runtime
            .prepare(active)
            .then(
              (handle) => {
                state.handle = handle
                observeReadiness(handle)
              },
              () => {
                state.phase = "recoverable-error"
              },
            )
            .finally(() => {
              state.applying = undefined
              progress()
            })
        },
        () => {
          state.phase = "recoverable-error"
          state.failure = "LOGINOM_STORE_READ_FAILED"
        },
      )
      .finally(() => {
        state.loading = undefined
      })
    return state.loading
  }

  function requireProfile() {
    if (state.closing) throw Error("LOGINOM_HOST_CLOSED")
    if (state.failure === "LOGINOM_STORE_READ_FAILED") throw Error(state.failure)
  }

  function observeReadiness(handle: RuntimeHandle) {
    const ready = () => {
      state.readiness = "ready"
      state.phase = state.pending ? "pending" : "ready"
      if (!state.failure) state.setupRequired = undefined
    }
    if (!handle.ready) return ready()
    state.readiness = "starting"
    state.phase = state.pending ? "pending" : "starting"
    void handle.ready.then(
      () => {
        if (state.closing || state.handle !== handle) return
        ready()
      },
      () => {
        if (state.closing || state.handle !== handle) return
        state.readiness = "recoverable-error"
        state.failure = "LOGINOM_RUNTIME_START_FAILED"
        state.phase = state.pending ? "pending" : "recoverable-error"
      },
    )
  }

  function clearValidations() {
    validations.forEach((entry) => clearTimeout(entry.timer))
    validations.clear()
  }
  function beginClose() {
    if (state.closing) return
    state.closing = true
    clearValidations()
    for (const controller of checks.keys()) controller.abort(Error("LOGINOM_HOST_CLOSED"))
  }
  function view(): Loginom.View {
    const current = state.active
    return {
      revision: state.revision,
      generation: current?.generation ?? 0,
      ...(state.setupRequired ? { setupRequired: state.setupRequired } : {}),
      url: settingsAddress(current?.url ?? Product.connection.url),
      username: current?.username ?? Product.connection.username,
      folder: `/${current?.username ?? Product.connection.username}`,
      hasPassword: !!current?.password,
      browser: { ...state.browser },
      state: recovery?.pending().length ? "recoverable-error" : state.phase,
      ...(recovery?.pending().length ? { recoveries: recovery.pending() } : {}),
      ...(state.failure ? { failure: state.failure } : {}),
    }
  }
  async function clearOwnedPending(candidate: ActiveConnection) {
    const persisted = await store.pending()
    if (state.pending !== candidate) return
    if (persisted?.generation === candidate.generation && persisted.revision === candidate.revision)
      await store.clearPending()
  }
  async function rejectPending(candidate: ActiveConnection, failure: string) {
    if (state.pending !== candidate) return
    state.pendingBrowser = undefined
    try {
      await clearOwnedPending(candidate)
    } catch {
      if (state.pending !== candidate) return
      // Only explicit cancellation should retry this cleanup.
      state.pendingRejected = true
      state.phase = "pending"
      state.failure = "LOGINOM_STORE_WRITE_FAILED"
      return
    }
    if (state.pending !== candidate) return
    state.pending = undefined
    state.phase = state.handle ? state.readiness : "recoverable-error"
    state.failure = failure
  }
  function progress() {
    if (
      state.closing ||
      !state.pending ||
      state.pendingRejected ||
      leases.size ||
      state.applying ||
      state.writing ||
      recovery?.pending().length
    )
      return
    const candidate = state.pending
    state.phase = "starting"
    state.applying = (async () => {
      const prepared = await runtime.prepare(candidate).catch(() => undefined)
      if (!prepared) {
        if (state.closing) return
        return rejectPending(candidate, "LOGINOM_RUNTIME_START_FAILED")
      }
      // Local activation may commit before the background catalog request settles.
      void prepared.ready?.catch(() => undefined)
      if (state.closing || state.pending !== candidate) {
        await prepared.close().catch(() => undefined)
        return
      }
      const committed = await store
        .staged(candidate.generation)
        .then((previous) => {
          if (!previous) return store.stage(candidate)
          if (
            previous.revision !== candidate.revision ||
            previous.url !== candidate.url ||
            previous.urlSource !== candidate.urlSource ||
            previous.username !== candidate.username ||
            previous.apiKey !== candidate.apiKey ||
            previous.password !== candidate.password
          )
            throw Error("LOGINOM_GENERATION_CONFLICT")
        })
        .then(() => store.activate(candidate.generation))
        .then(
          () => true,
          async () => {
            // A directory fsync can fail after rename has already changed the active pointer.
            // Keep the live runtime aligned with that pointer; report the durability failure.
            state.failure = "LOGINOM_STORE_WRITE_FAILED"
            const persisted = await store.read().catch(() => undefined)
            return (
              persisted?.generation === candidate.generation &&
              persisted.revision === candidate.revision &&
              persisted.url === candidate.url &&
              persisted.username === candidate.username &&
              persisted.apiKey === candidate.apiKey &&
              persisted.password === candidate.password
            )
          },
        )
      if (!committed) {
        await prepared.close().catch(() => undefined)
        return rejectPending(candidate, "LOGINOM_STORE_WRITE_FAILED")
      }
      const previous = state.handle
      state.active = candidate
      state.browser = state.pendingBrowser ?? { state: "unknown" }
      state.pendingBrowser = undefined
      state.handle = prepared
      state.pending = undefined
      // Finish the store writes before a window can observe successful activation.
      await store.clearPending().catch(() => {
        state.failure = "LOGINOM_STORE_WRITE_FAILED"
      })
      observeReadiness(prepared)
      await previous?.close().catch(() => undefined)
    })().finally(() => {
      state.applying = undefined
      progress()
    })
  }
  const api: Loginom.API = {
    async acknowledgeRecovery(input) {
      requireProfile()
      if (input.revision !== state.revision) throw Error("LOGINOM_REVISION_CONFLICT")
      if (state.applying || state.writing) throw Error("LOGINOM_APPLICATION_PENDING")
      if ([...leases.values()].some((lease) => lease.active)) throw Error("LOGINOM_RECOVERY_BUSY")
      if (!recovery) throw Error("LOGINOM_RECOVERY_UNAVAILABLE")
      const ids = recovery.pending()
      if (
        ids.length !== input.ids.length ||
        new Set(input.ids).size !== ids.length ||
        input.ids.some((id) => !ids.includes(id))
      )
        throw Error("LOGINOM_RECOVERY_CONFLICT")
      state.writing = true
      state.recovering = (async () => {
        await state.handle?.reset?.()
        if (state.closing) throw Error("LOGINOM_HOST_CLOSED")
        await recovery.acknowledge(input.ids)
        leases.clear()
      })()
      try {
        await state.recovering
      } finally {
        state.recovering = undefined
        state.writing = false
      }
      clearValidations()
      progress()
      return view()
    },
    async read() {
      if (state.closing) throw Error("LOGINOM_HOST_CLOSED")
      if (state.failure === "LOGINOM_STORE_READ_FAILED") await loadProfile()
      requireProfile()
      return view()
    },
    async status() {
      return view()
    },
    async check(input) {
      requireProfile()
      const decoded = decodeCandidate(input)
      if (Option.isNone(decoded)) throw new Error("LOGINOM_CANDIDATE_INVALID")
      const candidate = decoded.value
      if (candidate.revision !== state.revision) throw new Error("LOGINOM_REVISION_CONFLICT")
      if (state.applying || state.writing) throw new Error("LOGINOM_APPLICATION_PENDING")
      validateAddress(candidate.url, candidate.username)
      let password = candidate.password.operation === "replace" ? candidate.password.value : ""
      if (candidate.password.operation === "preserve") {
        const active = state.active
        if (!active || active.username !== candidate.username || !sameAddress(active.url, candidate.url))
          throw new Error("LOGINOM_PASSWORD_REQUIRED")
        password = active.password
      }
      const record = {
        generation: state.generation + 1,
        revision: state.revision + 1,
        url: settingsAddress(candidate.url),
        // Retain private provenance for the validated user choice. Startup
        // preserves saved URLs independently of this marker.
        urlSource: "explicit" as const,
        username: candidate.username,
        // The knowledge service uses the built-in key; a key sent by older clients is ignored.
        apiKey: "",
        password,
      }
      const controller = new AbortController()
      const checking = Promise.resolve().then(() => runtime.check(record, controller.signal))
      checks.set(controller, checking)
      const browser = (await checking
        .catch((error: unknown) => {
          if (error instanceof Error && error.message === "LOGINOM_RUNTIME_CLEANUP_FAILED")
            state.checkCleanupFailed = true
          controller.signal.throwIfAborted()
          const code =
            error instanceof Error &&
            [
              "LOGINOM_KNOWLEDGE_AUTH_FAILED",
              "LOGINOM_KNOWLEDGE_UNAVAILABLE",
              "LOGINOM_LOGIN_REJECTED",
              "LOGINOM_ACCOUNT_MISMATCH",
              "LOGINOM_LOGIN_UNAVAILABLE",
              "LOGINOM_BROWSER_START_FAILED",
            ].includes(error.message)
              ? error.message
              : "LOGINOM_CONNECTION_CHECK_FAILED"
          throw new Error(code, { cause: error })
        })
        .finally(() => checks.delete(controller))) ?? { state: "unknown" as const }
      if (state.closing) throw new Error("LOGINOM_HOST_CLOSED")
      if (candidate.revision !== state.revision || state.applying || state.writing)
        throw new Error("LOGINOM_REVISION_CONFLICT")
      if (
        state.active?.url === record.url &&
        state.active.username === record.username &&
        state.active.password === record.password
      )
        state.browser = { ...browser }
      const validationId = randomUUID()
      const expiresAt = Date.now() + 5 * 60_000
      validations.forEach((entry, key) => {
        if (entry.expiresAt <= Date.now()) validations.delete(key)
      })
      const timer = setTimeout(() => validations.delete(validationId), 5 * 60_000)
      timer.unref()
      validations.set(validationId, { candidate: record, browser, expiresAt, timer })
      return { validationId, expiresAt, browser: { ...browser } }
    },
    async save(input) {
      requireProfile()
      if (input.revision !== state.revision) throw new Error("LOGINOM_REVISION_CONFLICT")
      if (state.applying || state.writing) throw new Error("LOGINOM_APPLICATION_PENDING")
      const validation = validations.get(input.validationId)
      if (!validation || validation.expiresAt <= Date.now()) throw new Error("LOGINOM_VALIDATION_EXPIRED")
      clearValidations()
      state.writing = true
      const candidate = { ...validation.candidate, generation: state.generation + 1, revision: state.revision + 1 }
      try {
        await store.savePending(candidate)
      } finally {
        state.writing = false
      }
      state.failure = undefined
      state.generation = candidate.generation
      state.revision = candidate.revision
      state.pending = candidate
      state.pendingRejected = undefined
      state.pendingBrowser = validation.browser
      state.phase = "pending"
      progress()
      return view()
    },
    async cancelPending(input) {
      requireProfile()
      if (input.revision !== state.revision) throw new Error("LOGINOM_REVISION_CONFLICT")
      // Once a filesystem commit begins, cancellation cannot race the active pointer.
      if (state.applying || state.writing) throw new Error("LOGINOM_APPLICATION_COMMITTING")
      const pending = state.pending
      if (!pending) return view()
      state.writing = true
      try {
        state.cancelling = state.pendingRejected ? clearOwnedPending(pending) : store.clearPending()
        await state.cancelling
      } finally {
        state.cancelling = undefined
        state.writing = false
      }
      if (state.pendingRejected) {
        state.pendingRejected = undefined
        if (state.failure === "LOGINOM_STORE_WRITE_FAILED") state.failure = undefined
      }
      state.pending = undefined
      state.pendingBrowser = undefined
      state.revision++
      clearValidations()
      state.phase = state.handle ? state.readiness : state.active ? "recoverable-error" : "unconfigured"
      return view()
    },
  }
  await loadProfile()
  return {
    beginClose,
    // Launcher-only update gate. Keep lease activity out of the public settings API.
    updateWorkState() {
      return {
        activeWork: [...leases.values()].some((lease) => lease.active),
        unsettledWork: [...leases.values()].some((lease) => lease.recovery) || Boolean(recovery?.pending().length),
      }
    },
    api,
    browserStatus(generation: number, browser: Loginom.BrowserStatus) {
      if (state.closing || generation !== state.active?.generation) return
      state.browser = { ...browser }
    },
    acquire(run: string) {
      if (
        state.closing ||
        state.pending ||
        state.writing ||
        recovery?.pending().length ||
        state.phase !== "ready" ||
        !state.active ||
        leases.has(run)
      )
        return
      const lease = { generation: state.active.generation, recovery: false, active: true }
      leases.set(run, lease)
      return {
        generation: lease.generation,
        // Uncertain effects outlive the model drain. Only reconciliation releases recovery.
        holdRecovery() {
          if (leases.get(run) === lease) lease.recovery = true
        },
        release() {
          if (leases.get(run) !== lease) return
          lease.active = false
          if (lease.recovery) return
          leases.delete(run)
          progress()
        },
        reconciled() {
          if (leases.get(run) !== lease) return
          lease.recovery = false
          if (lease.active) return
          leases.delete(run)
          progress()
        },
      }
    },
    async settled() {
      while (state.applying) await state.applying
    },
    async close() {
      beginClose()
      await state.loading?.catch(() => undefined)
      await Promise.allSettled([...checks.values()])
      clearValidations()
      await state.recovering?.catch(() => undefined)
      await state.applying
      await state.cancelling?.catch(() => undefined)
      // Keep the candidate owned until any in-flight pending cleanup has settled.
      state.pending = undefined
      await state.handle?.close()
      state.handle = undefined
      state.phase = state.active ? "recoverable-error" : "unconfigured"
      if (state.checkCleanupFailed) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
    },
  }
}

// The browser adds its automation flag privately; old saved URLs may contain it.
function settingsAddress(value: string) {
  const url = new URL(value)
  if (!url.searchParams.has("testable")) return value
  url.searchParams.delete("testable")
  return url.href
}

function sameAddress(left: string, right: string) {
  const normalize = (value: string) => {
    const url = new URL(value)
    url.searchParams.delete("testable")
    return url.href
  }
  return normalize(left) === normalize(right)
}

function validateAddress(url: string, username: string) {
  if (!URL.canParse(url)) throw new Error("LOGINOM_URL_INVALID")
  const parsed = new URL(url)
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("LOGINOM_URL_INVALID")
  if (!username || username === "." || username === ".." || /[\/\\\x00-\x1f\x7f]/.test(username))
    throw new Error("LOGINOM_USERNAME_INVALID")
}

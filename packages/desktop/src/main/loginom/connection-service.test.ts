import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { connectionStore } from "./connection-store"
import { credentials } from "./credentials"
import { connectionService, type ConnectionRuntime } from "./connection-service"
import type { Loginom } from "@opencode-ai/schema/loginom"

const candidate: Loginom.Candidate = {
  revision: 0,
  url: "http://example.test/app/?a=b",
  username: "User",
  apiKey: { operation: "replace", value: "private-api-key" },
  password: { operation: "empty" },
}
async function fixture(
  runtime?: ConnectionRuntime,
  overrideStore?: (store: ReturnType<typeof connectionStore>) => Partial<ReturnType<typeof connectionStore>>,
) {
  const directory = await mkdtemp(join(tmpdir(), "loginom-service-"))
  const closed: number[] = []
  const store = connectionStore(directory, credentials("linux"))
  const service = await connectionService(
    { ...store, ...overrideStore?.(store) },
    runtime ?? {
      async check() {},
      async prepare(record) {
        return {
          async close() {
            closed.push(record.generation)
          },
        }
      },
    },
  )
  return {
    service,
    store,
    closed,
    async close() {
      await service.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}
async function save(service: Awaited<ReturnType<typeof connectionService>>, input = candidate) {
  const validation = await service.api.check(input)
  await service.api.save({ validationId: validation.validationId, revision: input.revision })
  await service.settled()
}

async function restartStatus(f: Awaited<ReturnType<typeof fixture>>) {
  await f.service.close()
  const restarted = await connectionService(f.store, {
    async check() {},
    async prepare() {
      return { async close() {} }
    },
  })
  try {
    await restarted.settled()
    return await restarted.api.status()
  } finally {
    await restarted.close()
  }
}

test("preserving a password requires the active connection's address and exact username", async () => {
  const checked: string[] = []
  const f = await fixture({
    async check(record) {
      checked.push(record.password)
    },
    async prepare() {
      return { async close() {} }
    },
  })
  const preserve = { operation: "preserve" as const }
  try {
    const defaults = await f.service.api.read()
    await expect(f.service.api.check({
      revision: 0, url: defaults.url, username: defaults.username, password: preserve,
    })).rejects.toThrow("LOGINOM_PASSWORD_REQUIRED")
    expect(checked).toEqual([])

    await save(f.service, { ...candidate, url: "https://active.example" })
    checked.length = 0
    const active = { ...candidate, revision: 1, url: "https://ACTIVE.example/?testable=true", password: preserve }
    for (const changes of [{ url: "https://other.example" }, { username: "user" }]) {
      await expect(f.service.api.check({ ...active, ...changes })).rejects.toThrow("LOGINOM_PASSWORD_REQUIRED")
    }
    expect(checked).toEqual([])
    await f.service.api.check(active)
    expect(checked).toEqual([""])
  } finally {
    await f.close()
  }
})

test("preserve checks the active credentials while a different connection awaits recovery", async () => {
  const checked: string[] = []
  const f = await fixture({
    async check(record) {
      checked.push(record.password)
    },
    async prepare() {
      return { async close() {} }
    },
  })
  try {
    await save(f.service, { ...candidate, password: { operation: "replace", value: "fixture-active" } })
    const lease = f.service.acquire("pending-connection")!
    lease.holdRecovery()
    lease.release()
    const pending = { revision: 1, url: "https://pending.example", username: "other-user" }
    await save(f.service, { ...pending, password: { operation: "replace", value: "fixture-pending" } })
    expect(await f.service.api.status()).toMatchObject({ generation: 1, revision: 2, state: "pending" })
    checked.length = 0
    const password = { operation: "preserve" as const }
    await f.service.api.check({ ...candidate, revision: 2, password })
    expect(checked).toEqual(["fixture-active"])
    await expect(f.service.api.check({ ...pending, revision: 2, password })).rejects.toThrow("LOGINOM_PASSWORD_REQUIRED")
    expect(checked).toEqual(["fixture-active"])
  } finally {
    await f.close()
  }
})

test("launcher update gate retains active leases and unsettled recovery across release", async () => {
  const f = await fixture()
  try {
    await save(f.service)
    expect(f.service.updateWorkState()).toEqual({ activeWork: false, unsettledWork: false })
    const lease = f.service.acquire("update-gate")!
    expect(f.service.updateWorkState()).toEqual({ activeWork: true, unsettledWork: false })
    lease.holdRecovery()
    expect(f.service.updateWorkState()).toEqual({ activeWork: true, unsettledWork: true })
    lease.release()
    expect(f.service.updateWorkState()).toEqual({ activeWork: false, unsettledWork: true })
    lease.reconciled()
    expect(f.service.updateWorkState()).toEqual({ activeWork: false, unsettledWork: false })
    f.service.beginClose()
    expect(f.service.acquire("new-work")).toBeUndefined()
  } finally {
    await f.close()
  }
})

test("safe views expose defaults and presence flags only; a successful save survives restart", async () => {
  const f = await fixture()
  try {
    expect(await f.service.api.read()).toMatchObject({
      revision: 0,
      username: "user",
      hasPassword: false,
      folder: "/user",
      state: "unconfigured",
    })
    await save(f.service)
    expect(await f.service.api.read()).toMatchObject({
      generation: 1,
      revision: 1,
      username: "User",
      folder: "/User",
      hasPassword: false,
      state: "ready",
    })
    expect(JSON.stringify(await f.service.api.read())).not.toContain("private-api-key")
    // A key sent by an older client is ignored; the built-in knowledge key is never stored.
    expect((await f.store.read())?.apiKey).toBe("")
  } finally {
    await f.close()
  }
})

test("automation query stays out of saved settings and restored public views", async () => {
  const f = await fixture()
  try {
    await save(f.service, { ...candidate, url: "https://example.test/app/?testable=false&a=b" })
    expect((await f.store.read())?.url).toBe("https://example.test/app/?a=b")
    expect((await f.service.api.read()).url).toBe("https://example.test/app/?a=b")
    await f.service.close()
    const record = (await f.store.read())!
    await f.store.stage({ ...record, generation: 2, revision: 2, url: "https://example.test/app/?a=b&testable=true" })
    await f.store.activate(2)
    const restored = await connectionService(f.store, {
      async check() {},
      async prepare() {
        return { async close() {} }
      },
    })
    try {
      await restored.settled()
      expect((await restored.api.read()).url).toBe("https://example.test/app/?a=b")
      expect((await restored.api.status()).url).toBe("https://example.test/app/?a=b")
      expect((await f.store.read())?.url).toContain("testable=true")
    } finally {
      await restored.close()
    }
  } finally {
    await f.close()
  }
})

test("a profile read failure prevents writes until the saved connection is read again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-service-"))
  const codec = credentials("linux")
  let locked = false
  let reads = 0
  const store = connectionStore(directory, {
    ...codec,
    decode(value) {
      reads++
      if (locked) throw new Error("credential store locked")
      return codec.decode(value)
    },
  })
  const saved = { ...candidate, generation: 4, revision: 4, password: "saved-password", apiKey: "" }
  await store.stage(saved)
  await store.activate(saved.generation)
  locked = true
  const ready = Promise.withResolvers<void>()
  const service = await connectionService(store, {
    async check() {},
    async prepare() {
      return { ready: ready.promise, async close() {} }
    },
  })
  try {
    await expect(service.api.read()).rejects.toThrow(/^LOGINOM_STORE_READ_FAILED$/)
    expect(await service.api.status()).toMatchObject({
      generation: 0,
      state: "recoverable-error",
      failure: "LOGINOM_STORE_READ_FAILED",
    })
    await expect(service.api.check(candidate)).rejects.toThrow(/^LOGINOM_STORE_READ_FAILED$/)
    await expect(service.api.save({ revision: 0, validationId: "unused" })).rejects.toThrow(
      /^LOGINOM_STORE_READ_FAILED$/,
    )
    await expect(service.api.cancelPending({ revision: 0 })).rejects.toThrow(/^LOGINOM_STORE_READ_FAILED$/)
    locked = false
    const beforeRetry = reads
    const views = await Promise.all([service.api.read(), service.api.read()])
    expect(reads).toBe(beforeRetry + 1)
    expect(views).toEqual([
      expect.objectContaining({ generation: 4, username: "User", hasPassword: true, state: "starting" }),
      expect.objectContaining({ generation: 4, username: "User", hasPassword: true, state: "starting" }),
    ])
    expect(views.every((view) => view.setupRequired === undefined)).toBe(true)
    ready.resolve()
    await ready.promise
    await service.settled()
    expect(await service.api.status()).toMatchObject({ generation: 4, state: "ready" })
    expect(await store.read()).toEqual(saved)
  } finally {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test("all windows still require setup after a first activation fails", async () => {
  const firstReady = Promise.withResolvers<void>()
  const f = await fixture({
    async check() {},
    async prepare(record) {
      return { ready: record.generation === 1 ? firstReady.promise : undefined, async close() {} }
    },
  })
  try {
    await save(f.service)
    expect(await f.service.api.read()).toMatchObject({ generation: 1, state: "starting", setupRequired: true })
    firstReady.reject(new Error("catalog unavailable"))
    await firstReady.promise.catch(() => undefined)
    expect(await f.service.api.read()).toMatchObject({
      generation: 1,
      state: "recoverable-error",
      failure: "LOGINOM_RUNTIME_START_FAILED",
      setupRequired: true,
    })
    await save(f.service, { ...candidate, revision: 1 })
    expect(await f.service.api.status()).toMatchObject({ generation: 2, state: "ready" })
    expect((await f.service.api.status()).setupRequired).toBeUndefined()
  } finally {
    await f.close()
  }
}, 20_000)

test("first setup waits for write finalization before publishing readiness", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-service-"))
  const store = connectionStore(directory, credentials("linux"))
  const cleanupStarted = Promise.withResolvers<void>()
  const cleanup = Promise.withResolvers<void>()
  const service = await connectionService(
    {
      ...store,
      async clearPending() {
        cleanupStarted.resolve()
        await cleanup.promise
      },
    },
    {
      async check() {},
      async prepare() {
        return { async close() {} }
      },
    },
  )
  try {
    const validation = await service.api.check(candidate)
    await service.api.save({ revision: candidate.revision, validationId: validation.validationId })
    await cleanupStarted.promise
    expect(await service.api.read()).toMatchObject({ generation: 1, state: "starting", setupRequired: true })
    cleanup.reject(new Error("directory fsync failed"))
    await service.settled()
    expect(await service.api.status()).toMatchObject({
      generation: 1,
      failure: "LOGINOM_STORE_WRITE_FAILED",
      setupRequired: true,
    })
  } finally {
    cleanup.resolve()
    await service.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 20_000)

test("two active drains and an ambiguous receipt hold the old generation and gate new work", async () => {
  const f = await fixture()
  try {
    await save(f.service)
    const first = f.service.acquire("chat-one/run-one")!
    const second = f.service.acquire("chat-two/run-two")!
    expect(first.generation).toBe(1)
    expect(f.service.acquire("chat-one/run-one")).toBeUndefined()
    second.holdRecovery()
    await save(f.service, { ...candidate, revision: 1, username: "Other", apiKey: { operation: "preserve" } })
    expect(await f.service.api.status()).toMatchObject({ state: "pending", generation: 1 })
    expect(f.service.acquire("chat-three/run-three")).toBeUndefined()
    first.release()
    second.release()
    expect(await f.service.api.status()).toMatchObject({ state: "pending", generation: 1 })
    second.reconciled()
    await f.service.settled()
    expect(await f.service.api.status()).toMatchObject({ state: "ready", generation: 2, username: "Other" })
    expect(f.closed).toEqual([1])
    expect(f.service.acquire("chat-three/run-three")?.generation).toBe(2)
  } finally {
    await f.close()
  }
})

test("cancelling a pending switch keeps the active identity and invalidates stale windows", async () => {
  const f = await fixture()
  try {
    await save(f.service)
    const run = f.service.acquire("run")!
    await save(f.service, { ...candidate, revision: 1, username: "Other" })
    await expect(f.service.api.cancelPending({ revision: 1 })).rejects.toThrow("LOGINOM_REVISION_CONFLICT")
    expect(await f.service.api.cancelPending({ revision: 2 })).toMatchObject({
      state: "ready",
      username: "User",
      generation: 1,
      revision: 3,
    })
    run.release()
    await f.service.settled()
    expect((await f.store.read())?.generation).toBe(1)
  } finally {
    await f.close()
  }
})

test("failed preparation clears the rejected pending connection before restart", async () => {
  const f = await fixture({
    async check(record) {
      if (record.generation === 2) return { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" }
    },
    async prepare(record) {
      if (record.generation === 2) throw new Error("internal failure private-api-key")
      return { async close() {} }
    },
  })
  try {
    await save(f.service)
    await save(f.service, { ...candidate, revision: 1, username: "Other" })
    expect(await f.service.api.status()).toMatchObject({
      generation: 1,
      revision: 2,
      state: "ready",
      username: "User",
      browser: { state: "unknown" },
      failure: "LOGINOM_RUNTIME_START_FAILED",
    })
    expect(await f.store.pending()).toBeUndefined()
    expect(await f.service.api.cancelPending({ revision: 2 })).toMatchObject({ generation: 1, revision: 2 })
    expect(await f.store.pending()).toBeUndefined()
    expect(await restartStatus(f)).toMatchObject({ generation: 1, state: "ready", username: "User" })
  } finally {
    await f.close()
  }
})

test.each(["stage", "activate"] as const)("failed %s before commit clears pending before restart", async (step) => {
  const f = await fixture(undefined, (store) =>
    step === "stage"
      ? {
          async stage(record) {
            if (record.generation === 2) throw Error("generation write failed")
            return store.stage(record)
          },
        }
      : {
          async activate(generation) {
            if (generation === 2) throw Error("active pointer write failed")
            return store.activate(generation)
          },
        },
  )
  try {
    await save(f.service)
    await save(f.service, { ...candidate, revision: 1, username: "Other" })
    expect(await f.service.api.status()).toMatchObject({
      generation: 1,
      revision: 2,
      state: "ready",
      failure: "LOGINOM_STORE_WRITE_FAILED",
    })
    expect(f.closed).toEqual([2])
    expect(await f.store.pending()).toBeUndefined()
    expect(await restartStatus(f)).toMatchObject({ generation: 1, state: "ready", username: "User" })
  } finally {
    await f.close()
  }
})

test.each(["read", "clear"] as const)("failed rollback %s leaves pending cancellable without another prepare", async (step) => {
  let prepares = 0
  let rollbackFails = false
  const f = await fixture(
    {
      async check() {},
      async prepare(record) {
        if (record.generation === 2 && ++prepares === 1) throw Error("runtime unavailable")
        return { async close() {} }
      },
    },
    (store) => ({
      async pending() {
        if (step === "read" && rollbackFails) throw Error("pending read failed")
        return store.pending()
      },
      async clearPending() {
        if (step === "clear" && rollbackFails) throw Error("pending removal failed")
        return store.clearPending()
      },
    }),
  )
  try {
    await save(f.service)
    rollbackFails = true
    await save(f.service, { ...candidate, revision: 1, username: "Rejected" })
    expect(prepares).toBe(1)
    expect(await f.service.api.status()).toMatchObject({
      generation: 1,
      revision: 2,
      state: "pending",
      failure: "LOGINOM_STORE_WRITE_FAILED",
    })
    expect(await f.store.pending()).toMatchObject({ generation: 2, revision: 2 })
    rollbackFails = false
    const cancelled = await f.service.api.cancelPending({ revision: 2 })
    expect(cancelled).toMatchObject({ generation: 1, revision: 3, state: "ready", username: "User" })
    expect(cancelled.failure).toBeUndefined()
    expect(await f.store.pending()).toBeUndefined()
    await save(f.service, { ...candidate, revision: 3, username: "Replacement" })
    expect(await f.store.read()).toMatchObject({ generation: 3, revision: 4, username: "Replacement" })
  } finally {
    await f.close()
  }
})

test("beginClose lets cancellation remove the rejected pending connection before returning", async () => {
  const reading = Promise.withResolvers<void>()
  const resumeRead = Promise.withResolvers<void>()
  let rollbackFailed = false
  const f = await fixture(
    {
      async check() {},
      async prepare(record) {
        if (record.generation === 2) throw Error("runtime unavailable")
        return { async close() {} }
      },
    },
    (store) => ({
      async pending() {
        if (rollbackFailed) {
          reading.resolve()
          await resumeRead.promise
        }
        return store.pending()
      },
      async clearPending() {
        if ((await store.pending())?.generation === 2 && !rollbackFailed) {
          rollbackFailed = true
          throw Error("pending removal failed")
        }
        return store.clearPending()
      },
    }),
  )
  try {
    await save(f.service)
    await save(f.service, { ...candidate, revision: 1, username: "Rejected" })
    expect(await f.service.api.status()).toMatchObject({ state: "pending", failure: "LOGINOM_STORE_WRITE_FAILED" })

    const cancelling = f.service.api.cancelPending({ revision: 2 })
    await reading.promise
    f.service.beginClose()
    resumeRead.resolve()

    expect(await cancelling).toMatchObject({ generation: 1, revision: 3, state: "ready" })
    expect(await f.store.pending()).toBeUndefined()
    expect(await restartStatus(f)).toMatchObject({ generation: 1, state: "ready", username: "User" })
  } finally {
    resumeRead.resolve()
    await f.close()
  }
})

test("close waits for rejected pending cleanup before reopening the profile", async () => {
  const reading = Promise.withResolvers<void>()
  const resumeRead = Promise.withResolvers<void>()
  let pauseCleanup = false
  const f = await fixture(
    {
      async check() {},
      async prepare(record) {
        if (record.generation === 2) throw Error("runtime unavailable")
        return { async close() {} }
      },
    },
    (store) => ({
      async pending() {
        if (pauseCleanup) {
          reading.resolve()
          await resumeRead.promise
        }
        return store.pending()
      },
    }),
  )
  try {
    await save(f.service)
    pauseCleanup = true
    const validation = await f.service.api.check({ ...candidate, revision: 1, username: "Rejected" })
    await f.service.api.save({ revision: 1, validationId: validation.validationId })
    await reading.promise

    const closing = f.service.close()
    resumeRead.resolve()
    await closing

    expect(await f.store.pending()).toBeUndefined()
    expect(await restartStatus(f)).toMatchObject({ generation: 1, state: "ready", username: "User" })
  } finally {
    resumeRead.resolve()
    await f.close()
  }
})

test("close clears pending after activation fails before commit", async () => {
  const closingPrepared = Promise.withResolvers<void>()
  const resumeClose = Promise.withResolvers<void>()
  const f = await fixture(
    {
      async check() {},
      async prepare(record) {
        return {
          async close() {
            if (record.generation !== 2) return
            closingPrepared.resolve()
            await resumeClose.promise
          },
        }
      },
    },
    (store) => ({
      async activate(generation) {
        if (generation === 2) throw Error("active pointer write failed")
        return store.activate(generation)
      },
    }),
  )
  try {
    await save(f.service)
    const validation = await f.service.api.check({ ...candidate, revision: 1, username: "Rejected" })
    await f.service.api.save({ revision: 1, validationId: validation.validationId })
    await closingPrepared.promise

    const closing = f.service.close()
    resumeClose.resolve()
    await closing

    expect(await f.store.pending()).toBeUndefined()
    expect(await restartStatus(f)).toMatchObject({ generation: 1, state: "ready", username: "User" })
  } finally {
    resumeClose.resolve()
    await f.close()
  }
})

test.each([
  { generation: 2, revision: 3 },
  { generation: 3, revision: 2 },
])("failed activation preserves a replacement pending record (%j)", async (newer) => {
  const f = await fixture(undefined, (store) => ({
    async activate(generation) {
      if (generation !== 2) return store.activate(generation)
      const active = (await store.read())!
      await store.stage({ ...active, generation: 4, revision: 4 })
      await store.activate(4)
      await store.savePending({ ...active, ...newer, username: "Replacement" })
      throw Error("active pointer changed")
    },
  }))
  try {
    await save(f.service)
    await save(f.service, { ...candidate, revision: 1, username: "Rejected" })
    expect(f.closed).toEqual([2])
    expect(await f.service.api.status()).toMatchObject({ generation: 1, failure: "LOGINOM_STORE_WRITE_FAILED" })
    expect(await f.store.read()).toMatchObject({ generation: 4 })
    expect(await f.store.pending()).toMatchObject({ ...newer, username: "Replacement" })
    await f.service.api.cancelPending({ revision: 2 })
    expect(await f.store.pending()).toMatchObject({ ...newer, username: "Replacement" })
  } finally {
    await f.close()
  }
})

test("close preserves pending when preparation finishes during shutdown", async () => {
  const preparing = Promise.withResolvers<void>()
  const prepared = Promise.withResolvers<void>()
  const f = await fixture({
    async check() {},
    async prepare(record) {
      if (record.generation === 2) {
        preparing.resolve()
        await prepared.promise
        throw Error("runtime stopped")
      }
      return { async close() {} }
    },
  })
  try {
    await save(f.service)
    const validation = await f.service.api.check({ ...candidate, revision: 1, username: "Other" })
    await f.service.api.save({ revision: 1, validationId: validation.validationId })
    await preparing.promise
    const closing = f.service.close()
    prepared.resolve()
    await closing
    expect(await f.store.pending()).toMatchObject({ generation: 2, revision: 2 })
  } finally {
    prepared.resolve()
    await f.close()
  }
})

test("failed authentication returns a bounded error and never saves candidate secrets", async () => {
  const f = await fixture({
    async check() {
      throw new Error("private-api-key password")
    },
    async prepare() {
      throw new Error("unreachable")
    },
  })
  try {
    await expect(f.service.api.check(candidate)).rejects.toThrow(/^LOGINOM_CONNECTION_CHECK_FAILED$/)
    expect(await f.store.read()).toBeUndefined()
    expect((await f.service.api.status()).state).toBe("unconfigured")
  } finally {
    await f.close()
  }
})

test("validation is one-use, revision-bound and cannot silently replace another window's save", async () => {
  const f = await fixture()
  try {
    const validation = await f.service.api.check(candidate)
    await f.service.api.save({ validationId: validation.validationId, revision: 0 })
    await f.service.settled()
    await expect(f.service.api.save({ validationId: validation.validationId, revision: 1 })).rejects.toThrow(
      "LOGINOM_VALIDATION_EXPIRED",
    )
    await expect(f.service.api.check(candidate)).rejects.toThrow("LOGINOM_REVISION_CONFLICT")
    await save(f.service, {
      ...candidate,
      revision: 1,
      apiKey: { operation: "preserve" },
      password: { operation: "replace", value: "new-password" },
    })
    await save(f.service, {
      ...candidate,
      revision: 2,
      apiKey: { operation: "preserve" },
      password: { operation: "preserve" },
    })
    expect((await f.store.read())?.password).toBe("new-password")
    await save(f.service, { ...candidate, revision: 3, apiKey: { operation: "preserve" } })
    expect((await f.store.read())?.password).toBe("")
  } finally {
    await f.close()
  }
})

for (const username of ["", ".", "..", "a/b", "a\\b", "a\nb"]) {
  test(`rejects unsafe username ${JSON.stringify(username)}`, async () => {
    const f = await fixture()
    try {
      await expect(f.service.api.check({ ...candidate, username })).rejects.toThrow("LOGINOM_USERNAME_INVALID")
    } finally {
      await f.close()
    }
  })
}
for (const url of ["file:///tmp/private", "https://user:password@example.test/", "not-a-url"]) {
  test(`rejects invalid Loginom URL`, async () => {
    const f = await fixture()
    try {
      await expect(f.service.api.check({ ...candidate, url })).rejects.toThrow("LOGINOM_URL_INVALID")
    } finally {
      await f.close()
    }
  })
}

test("replacing pending settings commits only the latest candidate", async () => {
  const f = await fixture()
  try {
    await save(f.service)
    const run = f.service.acquire("run")!
    await save(f.service, {
      ...candidate,
      revision: 1,
      apiKey: { operation: "replace", value: "replacement-key" },
      username: "Second",
    })
    await save(f.service, { ...candidate, revision: 2, apiKey: { operation: "preserve" }, username: "Third" })
    expect(await f.service.api.status()).toMatchObject({ state: "pending", generation: 1, revision: 3 })
    run.release()
    await f.service.settled()
    expect(await f.store.read()).toMatchObject({ generation: 3, username: "Third", apiKey: "" })
  } finally {
    await f.close()
  }
})

test("released recovery leases cannot resume ordinary execution", async () => {
  const f = await fixture()
  try {
    await save(f.service)
    const run = f.service.acquire("run")!
    run.holdRecovery()
    run.release()
    await save(f.service, { ...candidate, revision: 1, username: "Second" })
    expect(f.service.acquire("new-run")).toBeUndefined()
    expect(Object.hasOwn(run, "resume")).toBe(false)
    expect((await f.service.api.status()).state).toBe("pending")
    run.reconciled()
    await f.service.settled()
    expect((await f.service.api.status()).generation).toBe(2)
  } finally {
    await f.close()
  }
})

test("post-rename durability failure keeps runtime and active file on the same generation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-commit-"))
  const store = connectionStore(directory, credentials("linux"))
  const closed: number[] = []
  const service = await connectionService(
    {
      ...store,
      async activate(generation) {
        await store.activate(generation)
        throw new Error("directory fsync failed")
      },
    },
    {
      async check() {},
      async prepare(record) {
        return {
          async close() {
            closed.push(record.generation)
          },
        }
      },
    },
  )
  try {
    await save(service)
    expect((await store.read())?.generation).toBe(1)
    expect(await service.api.status()).toMatchObject({
      generation: 1,
      state: "ready",
      failure: "LOGINOM_STORE_WRITE_FAILED",
    })
    expect(service.acquire("after-commit")?.generation).toBe(1)
    expect(closed).toEqual([])
  } finally {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  }
})

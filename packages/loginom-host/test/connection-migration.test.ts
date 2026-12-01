import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Product } from "@loginom-ai-agent/product"
import { connectionStore } from "../src/connection/connection-store"
import { connectionService, type ConnectionRuntime } from "../src/connection/connection-service"
import { credentials, type CredentialCodec } from "../src/connection/credentials"
import { cliCredentials } from "../src/connection/cli-credentials"
import { secretTool } from "./fixtures/secret-tool"

const original = {
  generation: 1,
  revision: 1,
  url: "http://logi-test-plan.bg.local/app/",
  username: "original-user",
  apiKey: "private-key",
  password: "private-password",
}

async function fixture(codec: CredentialCodec) {
  const directory = await mkdtemp(join(tmpdir(), "loginom-migration-"))
  const store = connectionStore(directory, codec)
  const prepared: string[] = []
  const services: Awaited<ReturnType<typeof connectionService>>[] = []
  const runtime: ConnectionRuntime = {
    async check() {},
    async prepare(record) {
      prepared.push(record.url)
      return { async close() {} }
    },
  }
  return {
    directory,
    store,
    prepared,
    runtime,
    async legacy(url = original.url, pendingUrl?: string) {
      await mkdir(join(directory, "generations"), { mode: 0o700 })
      const record = {
        generation: 1, revision: 1, url, urlSource: "explicit", username: original.username,
        secrets: await codec.encode(original),
      }
      await writeFile(join(directory, "connection.json"), JSON.stringify(record), { mode: 0o600 })
      await writeFile(join(directory, "generations", "1.json"), JSON.stringify(record), { mode: 0o600 })
      if (pendingUrl) {
        const pending = { ...record, url: pendingUrl, generation: 2, revision: 2 }
        await writeFile(join(directory, "pending.json"), JSON.stringify(pending), { mode: 0o600 })
        await writeFile(join(directory, "generations", "2.json"), JSON.stringify(pending), { mode: 0o600 })
      }
    },
    async marker() {
      return readFile(join(directory, "v040-migration.json"), "utf8")
    },
    async start(profileStore = connectionStore(directory, codec)) {
      const service = await connectionService(profileStore, runtime)
      services.push(service)
      await service.settled()
      return service
    },
    async history() {
      return readFile(join(directory, "generations", "1.json"), "utf8")
    },
    async close() {
      await Promise.all(services.map((service) => service.close()))
      await rm(directory, { recursive: true, force: true })
    },
  }
}

for (const [name, codec] of [
  ["Desktop", credentials("linux")],
  ["CLI", cliCredentials("linux")],
] as const) {
  test(`${name}: v0.4.0 resets a legacy foreign host before preparing any runtime and removes stored secrets`, async () => {
    const f = await fixture(codec)
    try {
      await f.legacy("http://10.200.11.224/app/", "https://pending.example/app/")
      const service = await f.start()
      expect(await service.api.status()).toMatchObject({
        url: Product.connection.url, username: "user", hasPassword: false, state: "unconfigured", generation: 0,
      })
      expect(f.prepared).toEqual([])
      expect(service.acquire("run")).toBeUndefined()
      expect(await f.store.read()).toBeUndefined()
      expect(await f.store.pending()).toBeUndefined()
      expect(await readdir(join(f.directory, "generations"))).toEqual([])
      expect(JSON.parse(await f.marker())).toEqual({ state: "complete" })
      expect((await stat(join(f.directory, "v040-migration.json"))).mode & 0o777).toBe(0o600)
      await service.close()
      const restarted = await f.start()
      expect(await restarted.api.status()).toMatchObject({ state: "unconfigured", hasPassword: false })
      expect(f.prepared).toEqual([])
    } finally { await f.close() }
  })

  for (const url of ["https://app.loginom.ai", "https://app.loginom.ai/app/", "https://app.loginom.ai/app/?testable=true"]) {
    test(`${name}: v0.4.0 preserves a legacy public host and its credentials (${url})`, async () => {
      const f = await fixture(codec)
      try {
        await f.legacy(url)
        const before = await readFile(join(f.directory, "connection.json"), "utf8")
        const history = await f.history()
        await f.start()
        expect(await readFile(join(f.directory, "connection.json"), "utf8")).toBe(before)
        expect(await f.history()).toBe(history)
        expect(await f.store.read()).toMatchObject({ url, password: original.password, username: original.username })
        expect(f.prepared).toEqual([url])
        expect(JSON.parse(await f.marker())).toEqual({ state: "complete" })
      } finally { await f.close() }
    })
  }

  test(`${name}: v0.4.0 is one-shot and permits another host to be saved afterwards`, async () => {
    const f = await fixture(codec)
    try {
      await f.legacy()
      const first = await f.start()
      const current = await first.api.status()
      const validation = await first.api.check({
        revision: current.revision, url: original.url, username: original.username,
        password: { operation: "replace", value: "new-password" },
      })
      await first.api.save({ revision: current.revision, validationId: validation.validationId })
      await first.settled()
      const saved = await readFile(join(f.directory, "connection.json"), "utf8")
      const marker = await f.marker()
      await first.close()
      const second = await f.start()
      expect(await second.api.status()).toMatchObject({ url: original.url, hasPassword: true, state: "ready" })
      expect(await f.store.read()).toMatchObject({ password: "new-password" })
      expect(await readFile(join(f.directory, "connection.json"), "utf8")).toBe(saved)
      expect(await f.marker()).toBe(marker)
    } finally { await f.close() }
  })

  test(`${name}: v0.4.0 marks a new profile without creating or resetting a connection`, async () => {
    const f = await fixture(codec)
    try {
      const service = await f.start()
      expect(await service.api.status()).toMatchObject({ state: "unconfigured", url: Product.connection.url })
      expect(await f.store.read()).toBeUndefined()
      expect(await f.store.pending()).toBeUndefined()
      expect(await readdir(join(f.directory, "generations"))).toEqual([])
      expect(JSON.parse(await f.marker())).toEqual({ state: "complete" })
      expect(f.prepared).toEqual([])
    } finally { await f.close() }
  })

  test(`${name}: v0.4.0 resumes interrupted removal before recording completion`, async () => {
    const f = await fixture(codec)
    try {
      await f.legacy()
      await writeFile(join(f.directory, "v040-migration.json"), JSON.stringify({ state: "resetting" }), { mode: 0o600 })
      await rm(join(f.directory, "connection.json"))
      const service = await f.start()
      expect(await service.api.status()).toMatchObject({ state: "unconfigured" })
      expect(await readdir(join(f.directory, "generations"))).toEqual([])
      expect(JSON.parse(await f.marker())).toEqual({ state: "complete" })
    } finally { await f.close() }
  })

  for (const publicPending of [false, true]) {
    test(`${name}: v0.4.0 preserves the public connection when only ${publicPending ? "active" : "pending"} is foreign`, async () => {
      const f = await fixture(codec)
      try {
        await f.legacy(
          publicPending ? original.url : Product.connection.url,
          publicPending ? Product.connection.url : original.url,
        )
        const service = await f.start()
        expect(await service.api.status()).toMatchObject({ url: Product.connection.url, username: original.username, hasPassword: true, state: "ready" })
        expect(await f.store.read()).toMatchObject({ url: Product.connection.url, password: original.password })
        expect(f.prepared).toEqual([Product.connection.url])
        expect(await readdir(join(f.directory, "generations"))).toEqual([publicPending ? "2.json" : "1.json"])
        expect(await f.store.pending()).toBeUndefined()
      } finally { await f.close() }
    })
  }

  for (const url of [original.url, original.url.slice(0, -1), `${original.url}?testable=true`]) {
    test(`${name}: explicit old-default URL survives setup, status and a fresh process (${url})`, async () => {
      const f = await fixture(codec)
      try {
        const first = await f.start()
        const validation = await first.api.check({
          revision: 0, url, username: original.username,
          apiKey: { operation: "replace", value: original.apiKey }, password: { operation: "empty" },
        })
        await first.api.save({ revision: 0, validationId: validation.validationId })
        await first.settled()
        const expected = url.includes("?") ? original.url : url
        expect(await first.api.status()).toMatchObject({ url: expected, generation: 1, state: "ready" })
        expect(await f.store.read()).toMatchObject({ url: expected, urlSource: "explicit", generation: 1 })
        expect(await first.api.read()).not.toHaveProperty("urlSource")
        const history = await f.history()
        await first.close()
        // Real process boundary; no Loginom/browser or model invocation. The
        // runtime adapter is the same no-I/O test boundary used by this suite.
        const child = Bun.spawn([process.execPath, "--eval", `
          import { connectionStore } from ${JSON.stringify(new URL("../src/connection/connection-store.ts", import.meta.url).href)};
          import { connectionService } from ${JSON.stringify(new URL("../src/connection/connection-service.ts", import.meta.url).href)};
          import { credentials } from ${JSON.stringify(new URL("../src/connection/credentials.ts", import.meta.url).href)};
          import { cliCredentials } from ${JSON.stringify(new URL("../src/connection/cli-credentials.ts", import.meta.url).href)};
          const store = connectionStore(process.argv[1], ${name === "CLI" ? "cliCredentials" : "credentials"}("linux"));
          const service = await connectionService(store, {async check(){}, async prepare(){return {async close(){}}}});
          await service.settled();
          console.log(JSON.stringify(await service.api.status()));
          await service.close();
        `, f.directory], { stdout: "pipe", stderr: "pipe" })
        const output = await new Response(child.stdout).text()
        const error = await new Response(child.stderr).text()
        expect(await child.exited, error).toBe(0)
        expect(JSON.parse(output)).toMatchObject({ url: expected, generation: 1, state: "ready" })
        expect(await f.history()).toBe(history)
        expect(await f.store.latestGeneration()).toBe(1)
      } finally { await f.close() }
    })
  }

  test(`${name}: explicit old-default choice requires another save after failed preparation and restart`, async () => {
    const f = await fixture(codec)
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      const first = await f.start()
      const input = {
        revision: 1, url: original.url, username: original.username,
        apiKey: { operation: "preserve" as const }, password: { operation: "preserve" as const },
      }
      const validation = await first.api.check(input)
      const prepare = f.runtime.prepare
      f.runtime.prepare = async () => { throw Error("unavailable") }
      await first.api.save({ revision: 1, validationId: validation.validationId })
      await first.settled()
      expect(await first.api.status()).toMatchObject({ generation: 1, failure: "LOGINOM_RUNTIME_START_FAILED" })
      expect(await f.store.pending()).toBeUndefined()
      await first.close()
      f.runtime.prepare = prepare
      const restarted = await f.start()
      expect(await restarted.api.status()).toMatchObject({ url: original.url, generation: 1, state: "ready" })
      expect(await f.store.read()).toEqual(original)
      const retry = await restarted.api.check(input)
      await restarted.api.save({ revision: 1, validationId: retry.validationId })
      await restarted.settled()
      expect(await restarted.api.status()).toMatchObject({ url: original.url, generation: 2, state: "ready" })
      // The new generation does not carry the saved key forward; Help uses the built-in key.
      expect(await f.store.read()).toMatchObject({ url: original.url, urlSource: "explicit", apiKey: "", password: original.password })
      expect(await f.store.latestGeneration()).toBe(2)
      expect(await f.store.pending()).toBeUndefined()
    } finally { await f.close() }
  })

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    `${name}: a write failure during activation does not replay the saved request when permissions are restored`,
    async () => {
      const f = await fixture(codec)
      const replacementUrl = "https://replacement.example/app/"
      try {
        await f.store.stage(original)
        await f.store.activate(1)
        const first = await f.start()
        const run = first.acquire("draining")!
        const validation = await first.api.check({
          revision: 1, url: replacementUrl, username: "replacement-user", password: { operation: "empty" },
        })
        expect(await first.api.save({ revision: 1, validationId: validation.validationId })).toMatchObject({
          generation: 1, state: "pending",
        })

        // Before activation can write anything, deny both atomic replacement and unlink in the actual store.
        const generations = join(f.directory, "generations")
        await chmod(f.directory, 0o500)
        try {
          await chmod(generations, 0o500)
          run.release()
          await first.settled()
          const failed = await first.api.status()
          expect(failed).toMatchObject({
            generation: 1, state: "ready", failure: "LOGINOM_STORE_WRITE_FAILED",
            cleanupFailure: "LOGINOM_PENDING_CLEAR_FAILED",
          })
          if (!failed.pendingNotice) throw Error("Missing pending notice")
          await expect(first.api.acknowledgePendingNotice({ id: failed.pendingNotice })).rejects.toThrow("LOGINOM_STORE_WRITE_FAILED")
          expect(await first.api.status()).toEqual(failed)
          expect(await f.store.read()).toEqual(original)
          expect(await f.store.pending()).toMatchObject({ url: replacementUrl })
          expect(first.acquire("after-failure")?.generation).toBe(1)
          await first.close()
        } finally {
          await chmod(f.directory, 0o700)
          await chmod(generations, 0o700)
        }

        const startsBeforeRestart = f.prepared.length
        const restarted = await f.start()
        expect(await restarted.api.status()).toMatchObject({
          generation: 1, state: "ready", url: original.url, failure: "LOGINOM_PENDING_NOT_APPLIED",
        })
        expect(f.prepared.slice(startsBeforeRestart)).toEqual([original.url])
        expect(await f.store.read()).toEqual(original)
        expect(await f.store.pending()).toBeUndefined()
      } finally { await f.close() }
    },
  )

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    `${name}: restores the active connection when it cannot claim a pending change at startup`,
    async () => {
      const f = await fixture(codec)
      const replacementUrl = "https://replacement.example/app/"
      try {
        await f.store.stage(original)
        await f.store.activate(1)
        const first = await f.start()
        expect(first.acquire("draining")?.generation).toBe(1)
        const validation = await first.api.check({
          revision: 1, url: replacementUrl, username: "replacement-user", password: { operation: "empty" },
        })
        expect(await first.api.save({ revision: 1, validationId: validation.validationId })).toMatchObject({
          generation: 1, state: "pending",
        })
        await first.close()

        await chmod(f.directory, 0o500)
        try {
          const readOnly = await f.start()
          expect(await readOnly.api.status()).toMatchObject({
            generation: 1, state: "ready", url: original.url, failure: "LOGINOM_PENDING_RESUME_FAILED",
          })
          expect(readOnly.acquire("after-restart")?.generation).toBe(1)
          expect(f.prepared).toEqual([original.url, original.url])
          await readOnly.close()
        } finally {
          await chmod(f.directory, 0o700)
        }

        const recovered = await f.start()
        expect(await recovered.api.status()).toMatchObject({ generation: 2, state: "ready", url: replacementUrl })
        expect(await recovered.api.status()).not.toHaveProperty("failure")
      } finally { await f.close() }
    },
  )

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    `${name}: reports a confirmed change that could not be handed off when permissions were lost`,
    async () => {
      const f = await fixture(codec)
      const replacementUrl = "https://replacement.example/app/"
      try {
        await f.store.stage(original)
        await f.store.activate(1)
        const first = await f.start()
        expect(first.acquire("draining")?.generation).toBe(1)
        const input = {
          revision: 1, url: replacementUrl, username: "replacement-user", password: { operation: "empty" as const },
        }
        const validation = await first.api.check(input)
        expect(await first.api.save({ revision: 1, validationId: validation.validationId })).toMatchObject({
          generation: 1, state: "pending",
        })

        await chmod(f.directory, 0o500)
        try {
          await first.close()
          const readOnly = await f.start()
          expect(await readOnly.api.status()).toMatchObject({
            generation: 1, state: "ready", failure: "LOGINOM_PENDING_NOT_APPLIED",
            cleanupFailure: "LOGINOM_PENDING_CLEAR_FAILED",
          })
          expect(await f.store.pending()).toMatchObject({ url: replacementUrl })
          await readOnly.close()
        } finally {
          await chmod(f.directory, 0o700)
        }

        const reopened = await f.start()
        const notApplied = { generation: 1, state: "ready", url: original.url, failure: "LOGINOM_PENDING_NOT_APPLIED" }
        expect(await reopened.api.status()).toMatchObject(notApplied)
        expect(await f.store.pending()).toBeUndefined()
        await reopened.close()

        const next = await f.start()
        expect(await next.api.status()).toMatchObject(notApplied)
        expect(f.prepared).toEqual([original.url, original.url, original.url, original.url])
        const retry = await next.api.check(input)
        await next.api.save({ revision: 1, validationId: retry.validationId })
        await next.settled()
        expect(await next.api.status()).toMatchObject({ generation: 2, state: "ready", url: replacementUrl })
        await next.close()

        const applied = await f.start()
        expect(await applied.api.status()).not.toHaveProperty("failure")
      } finally { await f.close() }
    },
  )

  test(`${name}: an already committed change does not get a discard notice on restart`, async () => {
    const f = await fixture(codec)
    try {
      const committed = { ...original, generation: 2, revision: 2 }
      await f.store.savePending(committed)
      await f.store.stage(committed)
      await f.store.activate(2)
      const restarted = await f.start()
      expect(await restarted.api.status()).toMatchObject({ generation: 2, state: "ready" })
      expect(await restarted.api.status()).not.toHaveProperty("failure")
      expect(await f.store.pending()).toBeUndefined()
    } finally { await f.close() }
  })

  test(`${name}: a clean restart resumes a change still queued behind a lease`, async () => {
    const f = await fixture(codec)
    const replacementUrl = "https://replacement.example/app/"
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      const first = await f.start()
      expect(first.acquire("draining")?.generation).toBe(1)
      const validation = await first.api.check({
        revision: 1, url: replacementUrl, username: "replacement-user", password: { operation: "empty" },
      })
      expect(await first.api.save({ revision: 1, validationId: validation.validationId })).toMatchObject({
        generation: 1, state: "pending",
      })
      await first.close()

      const restarted = await f.start()
      expect(await restarted.api.status()).toMatchObject({ generation: 2, state: "ready", url: replacementUrl })
      expect(await f.store.pending()).toBeUndefined()
    } finally { await f.close() }
  })

  test(`${name}: a change rejected on startup stays visible after the next restart`, async () => {
    const f = await fixture(codec)
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      const input = {
        revision: 1,
        url: "https://replacement.example/app/",
        username: "replacement-user",
        password: { operation: "empty" as const },
      }
      const first = await f.start()
      expect(first.acquire("draining")?.generation).toBe(1)
      const validation = await first.api.check(input)
      expect(await first.api.save({ revision: 1, validationId: validation.validationId })).toMatchObject({
        generation: 1,
        state: "pending",
      })
      await first.close()

      const prepare = f.runtime.prepare
      f.runtime.prepare = (candidate) =>
        candidate.url === input.url ? Promise.reject(Error("LOGINOM_RUNTIME_TIMEOUT")) : prepare(candidate)
      const rejected = await f.start()
      const ready = { generation: 1, state: "ready", url: original.url }
      expect(await rejected.api.status()).toMatchObject({ ...ready, failure: "LOGINOM_RUNTIME_TIMEOUT" })
      expect(await f.store.pending()).toBeUndefined()
      await rejected.close()

      f.runtime.prepare = prepare
      const reopened = await f.start()
      expect(await reopened.api.status()).toMatchObject({ ...ready, failure: "LOGINOM_PENDING_NOT_APPLIED" })
      expect(reopened.acquire("draining")?.generation).toBe(1)
      const retry = await reopened.api.check(input)
      expect(await reopened.api.save({ revision: 1, validationId: retry.validationId })).not.toHaveProperty("failure")
      expect(await reopened.api.cancelPending({ revision: 2 })).toMatchObject(ready)
      await reopened.close()

      const afterCancel = await f.start()
      expect(await afterCancel.api.status()).toMatchObject(ready)
      expect(await afterCancel.api.status()).not.toHaveProperty("failure")
    } finally {
      await f.close()
    }
  })

  test(`${name}: retries deleting rejected pending settings on startup without preparing them again`, async () => {
    const f = await fixture(codec)
    const replacementUrl = "https://replacement.example/app/"
    const prepare = f.runtime.prepare
    const blockedStore = () => ({
      ...connectionStore(f.directory, codec),
      async clearPending() { throw Error("EPERM") },
    })
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      const first = await f.start(blockedStore())
      f.runtime.prepare = async (candidate) => {
        f.prepared.push(candidate.url)
        throw Error("LOGINOM_RUNTIME_TIMEOUT")
      }
      const input = {
        revision: 1, url: replacementUrl, username: "replacement-user",
        password: { operation: "replace" as const, value: "replacement-password" },
      }
      const validation = await first.api.check(input)
      await first.api.save({ revision: 1, validationId: validation.validationId })
      await first.settled()
      expect(await first.api.status()).toMatchObject({
        generation: 1, state: "ready", failure: "LOGINOM_RUNTIME_TIMEOUT",
        cleanupFailure: "LOGINOM_PENDING_CLEAR_FAILED",
      })
      expect(await f.store.pending()).toMatchObject({ url: replacementUrl })
      expect(first.acquire("on-original")?.generation).toBe(1)
      await first.close()

      f.runtime.prepare = prepare
      const retriedWithFailure = await f.start(blockedStore())
      expect(await retriedWithFailure.api.status()).toMatchObject({
        generation: 1, state: "ready", failure: "LOGINOM_PENDING_NOT_APPLIED",
        cleanupFailure: "LOGINOM_PENDING_CLEAR_FAILED",
      })
      expect(await f.store.pending()).toMatchObject({ url: replacementUrl })
      await retriedWithFailure.close()

      const restarted = await f.start()
      expect(await restarted.api.status()).toMatchObject({
        generation: 1, state: "ready", url: original.url, failure: "LOGINOM_PENDING_NOT_APPLIED",
      })
      expect(f.prepared).toEqual([original.url, replacementUrl, original.url, original.url])
      expect(await f.store.read()).toEqual(original)
      expect(await f.store.pending()).toBeUndefined()

      const retry = await restarted.api.check(input)
      await restarted.api.save({ revision: 1, validationId: retry.validationId })
      await restarted.settled()
      expect(await f.store.read()).toMatchObject({ generation: 2, url: replacementUrl })
    } finally { await f.close() }
  })

  test(`${name}: acknowledging a rejected change leaves the active generation's startup error visible`, async () => {
    const f = await fixture(codec)
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      await f.store.recordPendingDiscard({ activeGeneration: 1, id: "notice" })
      f.runtime.prepare = async () => { throw Error("LOGINOM_RUNTIME_TIMEOUT") }

      const service = await f.start()
      const failed = { generation: 1, state: "recoverable-error", runtimeFailure: "LOGINOM_RUNTIME_TIMEOUT" }
      expect(await service.api.status()).toMatchObject({
        ...failed, failure: "LOGINOM_PENDING_NOT_APPLIED", pendingNotice: "notice",
      })
      expect(await service.api.acknowledgePendingNotice({ id: "notice" })).toMatchObject({
        ...failed, failure: "LOGINOM_RUNTIME_TIMEOUT",
      })
      expect(await service.api.status()).not.toHaveProperty("pendingNotice")
      expect(service.acquire("failed-generation")).toBeUndefined()
    } finally { await f.close() }
  })

  test(`${name}: tasks can enter the ready generation while a notice acknowledgment writes the profile`, async () => {
    const f = await fixture(codec)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      await f.store.recordPendingDiscard({ activeGeneration: 1, id: "notice" })
      const service = await f.start({
        ...f.store,
        async clearPendingDiscard() {
          entered.resolve()
          await release.promise
          await f.store.clearPendingDiscard()
        },
      })
      const acknowledgement = service.api.acknowledgePendingNotice({ id: "notice" })
      await entered.promise
      const lease = service.acquire("during-acknowledgment")
      expect(lease?.generation).toBe(1)
      lease?.release()
      const validation = await service.api.check({
        revision: 1, url: original.url, username: original.username, password: { operation: "preserve" },
      })
      const change = { revision: 1, validationId: validation.validationId }
      await expect(service.api.save(change)).rejects.toThrow("LOGINOM_APPLICATION_PENDING")
      release.resolve()
      expect(await acknowledgement).not.toHaveProperty("pendingNotice")
      expect(await service.api.save(change)).toMatchObject({ revision: 2 })
    } finally {
      release.resolve()
      await f.close()
    }
  })

  test(`${name}: preserves current-version stand URLs and secrets across restarts`, async () => {
    for (const url of [
      original.url,
      original.url.slice(0, -1),
      "https://private.example/app/",
      `${original.url}?custom=1`,
      "http://logi-test-plan.bg.local/other/",
    ]) {
      const f = await fixture(codec)
      try {
        await f.store.stage({ ...original, url })
        await f.store.activate(1)
        await f.start()
        expect(await f.store.read()).toEqual({ ...original, url })
        expect(f.prepared).toEqual([url])
        await f.start()
        expect(await f.store.read()).toEqual({ ...original, url })
        expect(await f.store.latestGeneration()).toBe(1)
      } finally {
        await f.close()
      }
    }
  })

  for (const url of [original.url, "https://pending.example/app/"]) {
    test(`${name}: pending settings take precedence (${url})`, async () => {
      const f = await fixture(codec)
      try {
        await f.store.stage(original)
        await f.store.activate(1)
        const pending = {
          ...original,
          url,
          generation: 2,
          revision: 2,
          username: "pending-user",
          apiKey: "pending-key",
        }
        await f.store.savePending(pending)
        await f.store.deferPending(pending)
        await f.start()
        expect(await f.store.read()).toEqual(pending)
        expect(f.prepared).toEqual([original.url, url])
      } finally {
        await f.close()
      }
    })
  }

  test(`${name}: preparation failure preserves durable settings and retries on restart`, async () => {
    const f = await fixture(codec)
    try {
      await f.store.stage(original)
      await f.store.activate(1)
      const prepare = f.runtime.prepare
      f.runtime.prepare = async () => {
        throw new Error("unavailable")
      }
      const failed = await f.start()
      expect(await failed.api.status()).toMatchObject({
        state: "recoverable-error",
      })
      expect(failed.acquire("run")).toBeUndefined()
      expect(await f.store.read()).toEqual(original)
      expect(await f.store.pending()).toBeUndefined()
      await failed.close()
      f.runtime.prepare = prepare
      await f.start()
      expect(await f.store.read()).toEqual(original)
    } finally {
      await f.close()
    }
  })

  test(`${name}: a fresh profile exposes the new default without saving a connection`, async () => {
    const f = await fixture(codec)
    try {
      const service = await f.start()
      expect(await service.api.read()).toMatchObject({
        url: Product.connection.url,
        state: "unconfigured",
        generation: 0,
      })
      expect(await f.store.read()).toBeUndefined()
      expect(f.prepared).toEqual([])
    } finally {
      await f.close()
    }
  })
}

// LAB-2380 п. 3: on an upgraded Linux Desktop profile, protecting its secrets (SEC-01) must not stop the recovery the
// control gets. A damaged pending record or older generation is left to the startup path as it is without the
// protection: the active connection starts and the failure is reported. The Desktop codec reaches Secret Service through
// a stand-in `secret-tool`, never the user's keyring; Secret Service exists only on Linux.
test.skipIf(process.platform !== "linux")("Desktop: an upgraded profile with a damaged pending change and generation restores the active connection as the control does", async () => {
  const keyring = await mkdtemp(join(tmpdir(), "loginom-keyring-"))
  const environment = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
  Object.assign(process.env, (await secretTool(keyring)).environment)
  const legacy = cliCredentials("linux")
  const active = { ...original, generation: 2, revision: 2 }
  try {
    for (const codec of [legacy, cliCredentials("linux", { root: keyring, resources: keyring, desktop: true })]) {
      const f = await fixture(codec)
      try {
        // A profile of an earlier Desktop: plaintext records, a generation and a pending change damaged since.
        const profile = connectionStore(f.directory, legacy)
        await profile.stage(original)
        await profile.activate(1)
        await profile.stage(active)
        await profile.activate(2)
        await writeFile(join(f.directory, "generations", "1.json"), "{not a record", { mode: 0o600 })
        await writeFile(join(f.directory, "pending.json"), '{"generation":3', { mode: 0o600 })

        const service = await f.start()
        expect(await service.api.status()).toMatchObject({
          generation: 2, state: "ready", url: original.url, failure: "LOGINOM_PENDING_RESUME_FAILED",
        })
        expect(f.prepared).toEqual([original.url])
        expect(await f.store.read()).toEqual(active)
        if (!codec.retireDesktopSecrets) continue

        // SEC-01 still holds for every record it can read: none keeps the password readable.
        for (const file of ["connection.json", "generations/2.json"]) {
          const text = await readFile(join(f.directory, file), "utf8")
          expect(text).toContain('"protection":"secret-service"')
          expect(text).not.toContain(original.password)
        }
        // A later change commits although the damaged generation cannot be read to erase.
        await f.store.stage({ ...active, generation: 3, revision: 3 })
        await f.store.activate(3)
        expect(JSON.parse(await readFile(join(f.directory, "generations", "2.json"), "utf8")).secrets).toMatchObject({
          retired: true,
        })
      } finally {
        await f.close()
      }
    }
  } finally {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]
      if (value !== undefined) process.env[key] = value
    }
    await rm(keyring, { recursive: true, force: true })
  }
})

async function desktopSecretFixture() {
  const keyring = await mkdtemp(join(tmpdir(), "loginom-keyring-"))
  const environment = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
  const tool = await secretTool(keyring)
  const f = await fixture(cliCredentials("linux", { root: keyring, resources: keyring, desktop: true }))
  Object.assign(process.env, tool.environment)
  return {
    ...f,
    vault: tool.vault,
    async removeKey() {
      for (const item of await readdir(tool.vault)) await rm(join(tool.vault, item))
    },
    async close() {
      try {
        await f.close()
      } finally {
        for (const [key, value] of Object.entries(environment)) {
          if (value === undefined) delete process.env[key]
          if (value !== undefined) process.env[key] = value
        }
        await rm(keyring, { recursive: true, force: true })
      }
    },
  }
}

for (const keyLost of [false, true]) {
  test.skipIf(process.platform !== "linux")(`Desktop: saves accepted during a turn survive clean shutdown (key lost: ${keyLost})`, async () => {
    const f = await desktopSecretFixture()
    const replacement = "replacement-password"
    try {
      await f.store.stage(original)
      await f.store.activate(original.generation)
      if (keyLost) await f.removeKey()
      f.runtime.check = async () => ({ state: "verified" })
      const first = await f.start()
      first.turn("run", "task", true)
      const checked = await first.api.check({
        revision: original.revision,
        url: original.url,
        username: original.username,
        password: { operation: "replace", value: replacement },
      }, true)
      expect(await first.api.save({ revision: original.revision, validationId: checked.validationId }, true))
        .toMatchObject({ state: "pending", revision: 2, application: { state: "pending", tasks: 1 } })
      await first.close()
      expect(await f.store.pending()).toMatchObject({ generation: 2, password: replacement })

      const restarted = await f.start()
      const status = await restarted.api.status()
      expect(status).toMatchObject({ state: "ready", generation: 2, revision: 2, hasPassword: true })
      expect(status).not.toHaveProperty("failure")
      expect(await f.store.read()).toMatchObject({ generation: 2, password: replacement })
      expect(await f.store.pending()).toBeUndefined()
    } finally {
      await f.close()
    }
  })
}

test.skipIf(process.platform !== "linux")("Desktop: damaged active settings do not leave readable plaintext history", async () => {
  const f = await desktopSecretFixture()
  try {
    const legacy = connectionStore(f.directory, cliCredentials("linux"))
    await legacy.stage(original)
    await legacy.activate(original.generation)
    expect(await f.history()).toContain(original.password)
    await writeFile(join(f.directory, "connection.json"), "{not a record")

    const service = await f.start()
    expect(await service.api.status()).toMatchObject({ state: "recoverable-error", failure: "LOGINOM_STORE_READ_FAILED" })
    const history = await f.history()
    expect(history).not.toContain(original.password)
    expect(history).toContain('"protection":"secret-service"')
    expect(await f.store.staged(original.generation)).toMatchObject({ password: original.password })
  } finally {
    await f.close()
  }
})

for (const sealedPending of [false, true]) {
  test.skipIf(process.platform !== "linux")(`Desktop: a lost key does not activate a legacy plaintext generation (sealed handoff: ${sealedPending})`, async () => {
    const f = await desktopSecretFixture()
    try {
      await f.store.stage(original)
      await f.store.activate(original.generation)
      await f.removeKey()
      const legacy = connectionStore(f.directory, cliCredentials("linux"))
      const pending = { ...original, generation: 2, revision: 2 }
      await legacy.stage(pending)
      if (sealedPending) await f.store.savePending(pending, original.generation)
      if (!sealedPending) await legacy.savePending(pending)
      await legacy.deferPending(pending)
      const active = join(f.directory, "connection.json")
      const protectedRecord = await readFile(active, "utf8")
      const vault = await readdir(f.vault)

      const service = await f.start()
      expect(await service.api.status()).toMatchObject({
        generation: 0, state: "recoverable-error", failure: "LOGINOM_CREDENTIAL_KEY_MISSING",
      })
      expect(await readFile(active, "utf8")).toBe(protectedRecord)
      expect(await readdir(f.vault)).toEqual(vault)
    } finally {
      await f.close()
    }
  })
}

test.skipIf(process.platform !== "linux")("Desktop: a lost key erases plaintext records and abandoned writes at startup", async () => {
  const f = await desktopSecretFixture()
  try {
    await f.store.stage(original)
    await f.store.activate(original.generation)
    await f.removeKey()
    const pending = { ...original, generation: 2, revision: 2 }
    const legacy = connectionStore(f.directory, credentials("linux"))
    await legacy.savePending(pending)
    await legacy.deferPending(pending)
    await connectionStore(f.directory, cliCredentials("linux")).stage(pending)
    const files = ["pending.json", "generations/2.json"].map((file) => join(f.directory, file))
    const abandoned = []
    for (const file of files) {
      const contents = await readFile(file, "utf8")
      expect(contents).toContain(pending.password)
      const temporary = `${file}.${randomUUID()}.tmp`
      await writeFile(temporary, contents, { mode: 0o600 })
      abandoned.push(Bun.file(temporary))
    }

    const service = await f.start()
    expect(await service.api.status()).toMatchObject({ state: "recoverable-error", failure: "LOGINOM_CREDENTIAL_KEY_MISSING" })
    const plaintext = []
    for (const path of files) {
      const file = Bun.file(path)
      if (!(await file.exists())) continue
      const contents = await file.text()
      if (contents.includes(pending.apiKey) || contents.includes(pending.password)) plaintext.push(path)
    }
    expect(plaintext).toEqual([])
    expect(await Promise.all(abandoned.map((file) => file.exists()))).toEqual([false, false])
    expect(await f.store.latestGeneration()).toBe(pending.generation)
    expect(await readdir(f.vault)).toEqual([])
  } finally {
    await f.close()
  }
})

test.skipIf(process.platform !== "linux")("Desktop: a lost Secret Service key permits a new encrypted save even after a failed activation", async () => {
  const f = await desktopSecretFixture()
  const replacement = "replacement-password"
  try {
    await f.store.stage(original)
    await f.store.activate(original.generation)
    await f.removeKey()

    f.runtime.check = async () => ({ state: "verified" })
    const prepare = f.runtime.prepare
    f.runtime.prepare = async () => { throw Error("LOGINOM_RUNTIME_START_FAILED") }
    const first = await f.start()
    const missing = {
      state: "recoverable-error", failure: "LOGINOM_CREDENTIAL_KEY_MISSING",
      url: original.url, username: original.username, hasPassword: false, revision: original.revision,
    }
    expect(await first.api.read()).toMatchObject(missing)
    const candidate = { revision: original.revision, url: original.url, username: original.username }
    await expect(first.api.check({ ...candidate, password: { operation: "preserve" } }, true))
      .rejects.toThrow("LOGINOM_PASSWORD_REQUIRED")
    const input = { ...candidate, password: { operation: "replace" as const, value: replacement } }
    const initial = await first.api.check(input, true)
    const locked = join(f.vault, "locked")
    const active = join(f.directory, "connection.json")
    const before = await readFile(active, "utf8")
    await writeFile(locked, "")
    await expect(first.api.save({ revision: candidate.revision, validationId: initial.validationId }, true))
      .rejects.toThrow("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
    expect(await readFile(active, "utf8")).toBe(before)
    expect(await f.store.pending()).toBeUndefined()
    await rm(locked)
    const unlocked = await first.api.check(input, true)
    await first.api.save({ revision: candidate.revision, validationId: unlocked.validationId }, true)
    await first.settled()
    expect(await first.api.status()).toMatchObject({ ...missing, revision: 2, pendingNotice: expect.any(String) })
    await first.close()

    f.runtime.prepare = prepare
    const restarted = await f.start()
    const restored = await restarted.api.read()
    expect(restored).toMatchObject(missing)
    if (!restored.pendingNotice) throw Error("Missing failed activation notice")
    const acknowledged = await restarted.api.acknowledgePendingNotice({ id: restored.pendingNotice })
    expect(acknowledged).not.toHaveProperty("pendingNotice")
    expect(acknowledged).toMatchObject(missing)
    const checked = await restarted.api.check(input, true)
    await restarted.api.save({ revision: candidate.revision, validationId: checked.validationId }, true)
    await restarted.settled()
    expect(await restarted.api.status()).toMatchObject({ state: "ready", hasPassword: true, generation: 2 })
    expect(await f.store.read()).toMatchObject({ password: replacement, generation: 2 })
    await restarted.close()
    expect(await (await f.start()).api.status()).toMatchObject({ state: "ready", generation: 2 })
    for (const file of ["connection.json", "generations/2.json"]) {
      const text = await readFile(join(f.directory, file), "utf8")
      expect(text).toContain('"protection":"secret-service"')
      expect(text).not.toContain(replacement)
    }
  } finally {
    await f.close()
  }
})

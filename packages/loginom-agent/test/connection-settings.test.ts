import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connectionService } from "@loginom-ai-agent/loginom-host/connection/connection-service"
import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store"
import { Loginom } from "@loginom-ai-agent/loginom-host/loginom"
import { credentials } from "@loginom-ai-agent/loginom-host/connection/credentials"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { Schema } from "effect"
import { NodeHostStartupError } from "@loginom-ai-agent/loginom-host/node-client"
import { ConnectionSettingsRpc, type Candidate, type Issue } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { connectionSettings } from "../src/connection-settings"
import { ServiceHost, type Connection } from "../src/host"

test.each([false, true])("the settings RPC answers while the Host handshake is pending (public stand disabled: %s)", async (publicStandDisabled) => {
  const data = await mkdtemp(join(tmpdir(), "settings-handshake-"))
  const handshake = Promise.withResolvers<Connection>()
  let reachable = true
  const connection: Connection = {
    port: { postMessage() {}, on() {}, start() {} },
    close: async () => {},
    request: async (method) => {
      if (method === "connection.probe") return { reachable }
      return {
        revision: 1,
        generation: 1,
        url: "https://loginom.example/app/",
        username: "analyst",
        folder: "/analyst",
        hasPassword: true,
        state: "ready",
      }
    },
  }
  await ServiceHost.start({ data, connect: () => handshake.promise })
  try {
    const settings = connectionSettings(undefined, { publicStandDisabled })
    const probe = () => settings.probe({}, {
      signal: new AbortController().signal,
      error: () => { throw Error("Unexpected probe error") },
    })
    const status = await Promise.race([settings.status(), Bun.sleep(300).then(() => "waiting for handshake")])
    expect(status).toEqual({ ok: true, state: "starting" })
    expect(await Promise.race([probe(), Bun.sleep(300).then(() => "waiting for handshake")])).toEqual({ reachable: false })

    handshake.resolve(connection)
    await handshake.promise
    const ready = await settings.status()
    expect(ready).toMatchObject({ ok: true, value: { state: "ready", username: "analyst" } })
    expect(await probe()).toEqual({ reachable: true })
    reachable = false
    expect(await probe()).toEqual({ reachable: false })
    expect(ready.ok && "value" in ready && ready.value.publicStandDisabled).toBe(publicStandDisabled ? true : undefined)
  } finally {
    handshake.resolve(connection)
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "linux")("saved connection checks follow the service's live network policy", async () => {
  const data = await mkdtemp(join(tmpdir(), "saved-probe-policy-"))
  try {
    const probeInput = Schema.decodeUnknownSync(Schema.Struct({ allowedOrigins: Schema.optionalKey(Schema.Array(Schema.String)) }))
    for (const hostname of ["0.0.0.0", "127.0.0.1"]) {
      let hits = 0
      using server = Bun.serve({
        hostname,
        port: 0,
        fetch() {
          hits++
          return new Response("Loginom fixture")
        },
      })
      const config = join(data, hostname)
      const store = connectionStore(join(config, "connection"), credentials("linux"))
      await store.initialize()
      await store.stage({
        url: server.url.href,
        username: "analyst",
        password: "TEST-PASSWORD",
        apiKey: "TEST-API-KEY",
        generation: 1,
        revision: 1,
      })
      await store.activate(1)
      const host = await connectionService(store, {
        async check(record) {
            await (await fetch(record.url, { proxy: false })).text()
            return { state: "verified" }
          },
        async prepare() { return { async close() {} } },
      })
      let contents = ""
      const network = NetworkMode.live(config, async () => MachinePolicy.parse(contents, join(config, "policy.json")))
      let validationRequest: unknown
      try {
        await ServiceHost.start({
          data: config,
          liveNetwork: network,
          connect: async () => ({
            port: { postMessage() {}, on() {}, start() {} },
            close: host.close,
            async request(method, input, _timeout, signal) {
              if (!signal) throw Error("Expected an operation signal")
              const { allowedOrigins } = probeInput(input)
              if (method === "connection.probe") return host.probe(signal, allowedOrigins)
              if (method === "connection.settings.check") {
                validationRequest = input
                return host.api.check(Schema.decodeUnknownSync(Loginom.Candidate)(input), true, signal, allowedOrigins)
              }
              throw Error("Unexpected request")
            },
          }),
        })
        const context = {
          signal: new AbortController().signal,
          error: () => { throw Error("Unexpected probe error") },
        }
        const settings = connectionSettings()
        const candidate: Candidate = {
          revision: 1,
          url: server.url.href,
          username: "analyst",
          password: { operation: "preserve" },
        }
        const local = hostname === "127.0.0.1"
        for (const [policy, allowed] of [
          ['{"network":"online"}', true],
          ['{"network":"device"}', local],
          ['{"network":"intranet"}', local],
          ['{', local],
          [JSON.stringify({ network: "intranet", allowedDestinations: [server.url.origin] }), true],
          ['{"network":"online"}', true],
        ] as const) {
          contents = policy
          const before = hits
          expect(await settings.probe({}, context)).toEqual({ reachable: allowed })
          expect(hits - before).toBe(allowed ? 1 : 0)
          expect((await settings.check(candidate, context)).ok).toBe(allowed)
          expect(hits - before).toBe(allowed ? 2 : 0)
          if (policy === '{"network":"online"}') expect(validationRequest).toMatchObject({ networkMode: "online" })
        }
      } finally {
        await ServiceHost.close()
        await host.close()
      }
    }
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})

test.each([
  ["LOGINOM_HOST_TIMEOUT", "LOGINOM_HOST_TIMEOUT"],
  ["private startup detail", "LOGINOM_HOST_REQUEST_FAILED"],
])("the settings RPC reports a rejected handshake with a safe reason (%s)", async (message, reason) => {
  const data = await mkdtemp(join(tmpdir(), "settings-handshake-"))
  const handshake = Promise.withResolvers<Connection>()
  await ServiceHost.start({ data, connect: () => handshake.promise })
  try {
    handshake.reject(new NodeHostStartupError(new Error(message), true))
    await handshake.promise.catch(() => undefined)

    const result = await connectionSettings().status()
    const unavailable = { ok: false, issue: "unavailable", reason } as const
    expect(result).toEqual(unavailable)
    expect(await ConnectionSettingsRpc.methods.status.output["~standard"].validate(result)).toEqual({ value: unavailable })
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

test("the settings RPC emits only the display status, even for a migrated address", async () => {
  const settings = connectionSettings(async () => ({
    revision: 3,
    generation: 2,
    url: "https://legacy:synthetic-password@loginom.example/app/?ticket=synthetic-token#synthetic-fragment",
    username: "analyst",
    folder: "/analyst",
    hasPassword: true,
    state: "pending",
    application: { state: "pending", tasks: 2 },
    password: "synthetic-password",
    apiKey: "synthetic-key",
  }))
  const result = await settings.status()
  expect(result).toEqual({
    ok: true,
    value: {
      revision: 3,
      generation: 2,
      url: "https://loginom.example/app/",
      username: "analyst",
      folder: "/analyst",
      hasPassword: true,
      state: "pending",
      application: { state: "pending", tasks: 2 },
      failed: false,
      recoveryPending: false,
    },
  })
})

test.each([
  ["LOGINOM_PENDING_CLEAR_FAILED", { pendingOutcome: "pendingCleanupFailed" }],
  ["LOGINOM_PENDING_RESUME_FAILED", { pendingOutcome: "pendingResumeFailed" }],
  ["LOGINOM_PENDING_NOT_APPLIED", { pendingOutcome: "pendingNotApplied" }],
])("settings report %s while the original connection is ready", async (failure, outcome) => {
  const settings = connectionSettings(async () => ({
    revision: 2,
    generation: 1,
    url: "https://loginom.example/app/",
    username: "analyst",
    folder: "/analyst",
    hasPassword: true,
    state: "ready",
    failure,
  }))
  const result = await settings.status()
  const validated = await ConnectionSettingsRpc.methods.status.output["~standard"].validate(result)
  expect(validated).toMatchObject({
    value: { ok: true, value: { generation: 1, state: "ready", failed: true, ...outcome } },
  })
})

test("settings keep the write failure alongside the cleanup warning", async () => {
  const settings = connectionSettings(async () => ({
    revision: 2, generation: 1, url: "https://loginom.example/app/", username: "analyst", folder: "/analyst",
    hasPassword: true, state: "ready", failure: "LOGINOM_STORE_WRITE_FAILED", cleanupFailure: "LOGINOM_PENDING_CLEAR_FAILED",
  }))
  expect(await settings.status()).toMatchObject({
    ok: true, value: { pendingOutcome: "pendingWriteFailed", pendingCleanupFailed: true },
  })
})

const input = {
  revision: 0,
  url: "https://loginom.example/",
  username: "analyst",
  password: { operation: "replace", value: "synthetic-password" },
} satisfies Candidate

test.each([
  ["LOGINOM_KNOWLEDGE_AUTH_FAILED", "knowledgeAuthFailed"],
  ["LOGINOM_LOGIN_UNAVAILABLE", "loginUnavailable"],
  ["LOGINOM_LOGIN_REJECTED", "credentialsRejected"],
] satisfies [string, Issue][])(
  "settings RPC translates %s without including the private cause",
  async (code, issue) => {
    const settings = connectionSettings(async () => {
      throw new Error(code, { cause: { password: input.password.value, apiKey: "synthetic-key" } })
    })
    expect(await settings.check(input, { signal: new AbortController().signal })).toEqual({ ok: false, issue })
  },
)

test("malformed Loginom settings input does not echo the password", async () => {
  const schema = ConnectionSettingsRpc.methods.check.input["~standard"]
  const invalid = await schema.validate({ ...input, password: { operation: input.password.value } })
  expect(invalid.issues).toBeDefined()
  expect(JSON.stringify(invalid)).not.toContain(input.password.value)
})

test("the settings RPC reports an unavailable service without a transport error", async () => {
  const settings = connectionSettings(async () => {
    throw new Error("LOGINOM_HOST_NOT_READY")
  })
  expect(await settings.status()).toEqual({ ok: false, issue: "unavailable" })
})

test.skipIf(process.platform !== "linux")(
  "Linux settings distinguish an unavailable password store, and Retry reads the profile again",
  async () => {
    const settings = connectionSettings(async (method) => {
      const failure = "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE"
      if (method === "connection.settings.save") throw Error(failure)
      return {
        revision: 0,
        generation: 0,
        url: "https://loginom.example/app/",
        username: "analyst",
        folder: "/analyst",
        hasPassword: false,
        state: "recoverable-error",
        failure: method === "connection.read" ? "LOGINOM_CREDENTIAL_KEY_MISSING" : failure,
      }
    })
    const expected = { ok: false, issue: "secretServiceUnavailable" } as const
    expect(await settings.status()).toEqual(expected)
    expect(await settings.save({ revision: 0, validationId: "checked" })).toEqual(expected)
    const retried = await settings.status({ retryProfile: true })
    expect(await ConnectionSettingsRpc.methods.status.output["~standard"].validate(retried)).toMatchObject({
      value: { ok: true, value: { secretServiceKeyMissing: true, failed: true, hasPassword: false } },
    })
  },
)

test("settings reject URL parameters before calling the Host and pass the active check signal", async () => {
  let called: AbortSignal | undefined
  const settings = connectionSettings(async (_method, _input, _timeout, signal) => {
    called = signal
    return { validationId: "checked", expiresAt: 1 }
  })
  const context = { signal: new AbortController().signal }
  const input = {
    revision: 0,
    url: "https://loginom.example/app/",
    username: "analyst",
    password: { operation: "empty" },
  } satisfies Candidate
  expect(await settings.check({ ...input, url: input.url + "?ticket=synthetic" }, context)).toEqual({
    ok: false,
    issue: "invalidAddress",
  })
  expect(called).toBeUndefined()
  expect(await settings.check(input, context)).toMatchObject({ ok: true })
  expect(called).toBe(context.signal)
})

test("the settings RPC reports a failed browser login without exposing recovery records", async () => {
  const stored = {
    revision: 1,
    generation: 1,
    url: "https://loginom.example/",
    username: "user",
    folder: "/user",
    hasPassword: true,
  }
  let recoveries: string[] = []
  const settings = connectionSettings(async () => ({
    ...stored,
    state: recoveries.length ? "recoverable-error" : "ready",
    browser: { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" },
    recoveries,
  }))
  expect(await settings.status()).toMatchObject({
    ok: true,
    value: { ...stored, state: "ready", failed: true, browserFailed: true, recoveryPending: false },
  })
  recoveries = ["fixture-recovery-id"]
  expect(await settings.status()).toEqual({
    ok: true,
    value: {
      ...stored, state: "recoverable-error", failed: true, browserFailed: true, recoveryPending: true,
      browser: { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" },
      recoveryToken: expect.any(String),
    },
  })
})

test("recovery only acknowledges the exact records the user confirmed", async () => {
  const view = {
    revision: 2, generation: 1, url: "https://loginom.example/", username: "user", folder: "/user", hasPassword: false,
  }
  let records = ["first-operation"]
  const acknowledgements: unknown[] = []
  const settings = connectionSettings(async (method, input) => {
    if (method === "connection.recover") {
      acknowledgements.push(input)
      records = []
    }

    return { ...view, state: records.length ? "recoverable-error" : "ready", recoveries: records }
  })
  async function snapshot() {
    const status = await settings.status()

    if (!status.ok || !("value" in status) || !status.value.recoveryToken) throw Error("Expected recovery confirmation")

    return { revision: status.value.revision, token: status.value.recoveryToken }
  }
  const request = { signal: new AbortController().signal }
  const stale = await snapshot()
  records.push("new-operation")
  expect(await settings.recover(stale, request)).toEqual({ ok: false, issue: "changed" })
  expect(acknowledgements).toEqual([])
  expect(await settings.recover(await snapshot(), request)).toMatchObject({
    ok: true,
    value: { state: "ready", recoveryPending: false },
  })
  expect(acknowledgements).toEqual([{ revision: 2, ids: ["first-operation", "new-operation"] }])
})

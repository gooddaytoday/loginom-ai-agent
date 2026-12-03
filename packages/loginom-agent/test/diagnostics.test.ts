import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connectionService } from "@loginom-ai-agent/loginom-host/connection/connection-service"
import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store"
import { credentials } from "@loginom-ai-agent/loginom-host/connection/credentials"
import { Schema } from "effect"
import { DiagnosticsRpc } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { Loginom } from "@loginom-ai-agent/loginom-host/loginom"
import { Product } from "@loginom-ai-agent/product"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { reservedSkillNames } from "@loginom-ai-agent/product/skills"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { createKnowledgeClient } from "../../loginom-runtime/client/lib/knowledge-client.mjs"
import { connectionSettings } from "../src/connection-settings"
import { diagnostics } from "../src/diagnostics"
import { ServiceHost, type Connection } from "../src/host"
import { temporaryData } from "./fixture/temporary-data"

const models = {
  transform: async () => ({ dispose: async () => {} }),
  default: async () => {
    throw new Error("No fixture default model")
  },
  list: async () => {
    throw new Error("No fixture model")
  },
}

async function reportModel(key: string, modelID: string) {
  await using profile = await temporaryData()
  await writeFile(join(profile.directory, "auth.json"), JSON.stringify({ test: { type: "api", key } }), { mode: 0o600 })
  return await readReport(modelID)
}

async function readReport(modelID: string) {
  const rpc = await diagnostics({
    ...models,
    async transform(register) {
      register({
        list: () => [],
        get: () => undefined,
        update: () => {},
        remove: () => {},
        default: { get: () => ({ providerID: "test", modelID }), set: () => {} },
        provider: { list: () => [], get: () => undefined },
      })
      return models.transform()
    },
  })
  const result = await rpc.report({}, {
    signal: new AbortController().signal,
    error: () => {
      throw new Error("Unexpected RPC error")
    },
  })
  expect(await DiagnosticsRpc.methods.report.output["~standard"].validate(result)).toEqual({ value: result })
  return JSON.parse(result)
}

const key = "fixture/+ keyÿ"

test.each([
  { form: "raw", modelID: key },
  { form: "URL", modelID: encodeURIComponent(key) },
  { form: "form", modelID: new URLSearchParams({ key }).toString().slice(4) },
  { form: "lowercase URL", modelID: "fixture%2f%2b%20key%c3%bf" },
  { form: "lowercase form", modelID: "fixture%2f%2b+key%c3%bf" },
  { form: "mixed-case form", modelID: "fixture%2f%2B+key%C3%Bf" },
  { form: "base64", modelID: "Zml4dHVyZS8rIGtlecO/" },
  { form: "base64url", modelID: "Zml4dHVyZS8rIGtlecO_" },
])("the diagnostics report RPC redacts the $form spelling of a known model credential", async ({ modelID }) => {
  expect(await reportModel(key, modelID)).toMatchObject({ model: "[redacted]" })
})

test("the diagnostics report RPC preserves case outside percent escapes", async () => {
  const modelID = "Fixture%2f%2b%20key%c3%bf"
  expect(await reportModel(key, modelID)).toMatchObject({ model: `test/${modelID}` })
})

test("the diagnostics report RPC handles a profile key with an unpaired surrogate", async () => {
  const malformedKey = "fixture\ud800/key"
  expect(await reportModel(malformedKey, "fixture-model")).toMatchObject({ model: "test/fixture-model" })
  expect(await reportModel(malformedKey, malformedKey)).toMatchObject({ model: "[redacted]" })
  expect(await reportModel(malformedKey, "fixture\\ud800/key")).toMatchObject({ model: "[redacted]" })
})

test("the diagnostics report RPC masks nonempty credentials shorter than four characters from the profile database", async () => {
  await using profile = await temporaryData()
  {
    using database = new Database(join(profile.directory, Product.database))
    database.run("CREATE TABLE credential (value TEXT NOT NULL)")
    database.run("CREATE TABLE account (access_token TEXT, refresh_token TEXT)")
    database.run("CREATE TABLE control_account (access_token TEXT, refresh_token TEXT)")
    for (const key of ["q", ":?", "!/+", ""])
      database.run("INSERT INTO credential VALUES (?)", [JSON.stringify({ type: "api", key })])
  }

  for (const modelID of ["example-!/+", "example-!%2f%2b", "example-:?", "example-q"])
    expect(await readReport(modelID)).toMatchObject({ model: "[redacted]" })

  expect(await readReport("fixture-model")).toMatchObject({ model: "test/fixture-model" })
})

test("diagnostics distinguishes verified bundled skills from the disconnected external catalog", async () => {
  await using profile = await temporaryData()
  const resources = join(profile.directory, "resources")
  for (const name of reservedSkillNames)
    await Bun.write(join(resources, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture skill.\n---\n`)
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }))
  const handshake = Promise.withResolvers<Connection>()
  await ServiceHost.start({ data: profile.directory, resources, connect: () => handshake.promise })
  const rpc = await diagnostics(models)
  const call = {
    signal: new AbortController().signal,
    error: () => {
      throw new Error("Unexpected RPC error")
    },
  }

  try {
    const result = await rpc.status({ check: false }, call)
    expect(result.catalog).toEqual({ bundled: true, source: "notConnected" })
    expect(await DiagnosticsRpc.methods.status.output["~standard"].validate(result)).toEqual({ value: result })
    await Bun.write(join(resources, "skills", "package-docs", "SKILL.md"), "Corrupted fixture")
    expect((await rpc.status({ check: true }, call)).catalog).toEqual({ bundled: false, source: "notConnected" })
  } finally {
    handshake.reject(new Error("Fixture finished"))
    await ServiceHost.close()
  }
})

test("diagnostics checks the shipped Help manifest, not just the readable README", async () => {
  await using profile = await temporaryData()
  const resources = join(profile.directory, "resources")
  const helpRoot = join(resources, "help")
  const files = ["data/README.md", "data/nested/page.md"]
  const content = "# Fixture documentation\n"
  for (const path of files) await Bun.write(join(helpRoot, "loginom-help", path), content)
  const sha256 = createHash("sha256").update(content).digest("hex")
  await Bun.write(join(helpRoot, "help-manifest.json"), JSON.stringify({ protocol: 1, files: files.map((path) => ({ path, sha256 })) }))
  const handshake = Promise.withResolvers<Connection>()
  await ServiceHost.start({ data: profile.directory, resources, connect: () => handshake.promise })
  const rpc = await diagnostics(models)
  const signal = new AbortController().signal
  const call = { signal, error: () => { throw new Error("Unexpected RPC error") } }
  const withHelp = { helpRoot, onPhase: undefined }

  try {
    const help = await createKnowledgeClient(withHelp, signal)
    await help.close()
    expect((await rpc.status({ check: false }, call)).help).toBe(true)
    await Bun.write(join(helpRoot, "loginom-help", "data/nested/page.md"), "Corrupted fixture")
    await expect(createKnowledgeClient(withHelp, signal)).rejects.toThrow("LOGINOM_KNOWLEDGE_UNAVAILABLE")
    expect((await rpc.status({ check: true }, call)).help).toBe(false)
  } finally {
    handshake.reject(new Error("Fixture finished"))
    await ServiceHost.close()
  }
})

test("a failed browser sign-in stays failed after reopening diagnostics even when Help is ready", async () => {
  let browser: Loginom.BrowserStatus = { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" }
  const connection = connectionSettings(async (method) => {
    if (method === "connection.settings.check") throw new Error("LOGINOM_LOGIN_REJECTED")
    if (method !== "connection.status") throw new Error("Unexpected Host request")
    return {
      revision: 3,
      generation: 2,
      url: "https://loginom.example/app/",
      username: "analyst",
      folder: "/analyst",
      hasPassword: true,
      state: "ready",
      browser,
    }
  })
  const rpc = await diagnostics(models, connection)
  const call = {
    signal: new AbortController().signal,
    error: () => {
      throw new Error("Unexpected RPC error")
    },
  }
  const results = []
  for (const check of [false, true, false]) results.push((await rpc.status({ check }, call)).loginom)
  expect(results).toEqual(["failed", "failed", "failed"])
  browser = { state: "unknown" }
  expect((await rpc.status({ check: false }, call)).loginom).toBe("unchecked")
  browser = { state: "verified" }
  expect((await rpc.status({ check: false }, call)).loginom).toBe("ready")
})

test.skipIf(process.platform !== "linux")("Check all refuses the saved external Loginom when policy is invalid", async () => {
  await using profile = await temporaryData()
  let hits = 0
  using server = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch() {
      hits++
      return new Response("Loginom fixture")
    },
  })
  const store = connectionStore(join(profile.directory, "connection"), credentials("linux"))
  await store.stage({
    url: server.url.href, username: "analyst", apiKey: "", password: "fixture-password",
    generation: 1, revision: 1,
  })
  await store.activate(1)
  const host = await connectionService(store, {
    async check(record) {
      await (await fetch(record.url, { proxy: false })).text()
      return { state: "verified" }
    },
    async prepare() { return { async close() {} } },
  })
  const checkInput = Schema.decodeUnknownSync(Schema.Struct({
    ...Loginom.Candidate.fields, allowedOrigins: Schema.optionalKey(Schema.Array(Schema.String)),
  }))
  const file = join(profile.directory, "policy.json")
  let contents = '{"network":"online"}'
  await ServiceHost.start({
    data: profile.directory,
    liveNetwork: NetworkMode.live(profile.directory, async () => MachinePolicy.parse(contents, file)),
    connect: async () => ({
      port: { postMessage() {}, on() {}, start() {} },
      close: host.close,
      async request(method, input, _timeout, signal) {
        if (method === "connection.status") return host.api.status()
        if (method === "connection.settings.check") {
          const candidate = checkInput(input)
          return host.api.check(candidate, true, signal, candidate.allowedOrigins)
        }
        throw Error("Unexpected request")
      },
    }),
  })
  try {
    const rpc = await diagnostics(models)
    const call = { signal: new AbortController().signal, error: () => { throw Error("Unexpected RPC error") } }
    expect(await rpc.status({ check: true }, call)).toMatchObject({ loginom: "ready", network: "online" })
    expect(hits).toBe(1)
    contents = '{'
    expect(await rpc.status({ check: true }, call)).toMatchObject({
      loginom: "failed", network: "device", policy: { state: "invalid", issue: "syntax" },
    })
    expect(hits).toBe(1)
    contents = '{"network":"online"}'
    expect(await rpc.status({ check: true }, call)).toMatchObject({ loginom: "ready", network: "online" })
    expect(hits).toBe(2)
  } finally {
    await ServiceHost.close()
    await host.close()
  }
})

test("diagnostics distinguishes an unsupported key and refreshes after the file is corrected", async () => {
  const data = await mkdtemp(join(tmpdir(), "diagnostics-policy-"))
  const file = join(data, "policy.json")
  let contents = '{"unknown":true}'
  await ServiceHost.start({
    data,
    liveNetwork: NetworkMode.live(data, async () => MachinePolicy.parse(contents, file)),
  })

  try {
    const rpc = await diagnostics(models)
    const call = {
      signal: new AbortController().signal,
      error: () => { throw new Error("Unexpected RPC error") },
    }
    const status = await rpc.status({ check: false }, call)
    expect(status).toMatchObject({ network: "device", policy: { state: "invalid", issue: "unsupported" }, policyFile: file })
    expect(await DiagnosticsRpc.methods.status.output["~standard"].validate(status)).toEqual({ value: status })
    expect(JSON.parse(await rpc.report({}, call))).toMatchObject({
      network: "device", policy: "invalid", policyDetails: { file, reason: "unsupported" },
    })

    contents = '{"network":"online"}'
    expect(await rpc.status({ check: false }, call)).toMatchObject({
      network: "online", policy: { state: "present" }, policyFile: file,
    })
    expect(JSON.parse(await rpc.report({}, call)).policyDetails).toEqual({ file })
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

test("diagnostics reports a pending Host handshake instead of a connection failure", async () => {
  const data = await mkdtemp(join(tmpdir(), "diagnostics-handshake-"))
  const handshake = Promise.withResolvers<Connection>()
  await ServiceHost.start({ data, connect: () => handshake.promise })

  try {
    const rpc = await diagnostics(models)
    const call = {
      signal: new AbortController().signal,
      error: () => {
        throw new Error("Unexpected RPC error")
      },
    }
    for (const check of [false, true]) {
      const result = await rpc.status({ check }, call)
      expect(result).toMatchObject({ loginom: "starting", address: "" })
      expect(await DiagnosticsRpc.methods.status.output["~standard"].validate(result)).toEqual({ value: result })
    }
  } finally {
    handshake.reject(new Error("Fixture finished"))
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

test("cancelling a diagnostics RPC cancels its saved Loginom check", async () => {
  const controller = new AbortController()
  const checking = Promise.withResolvers<AbortSignal | undefined>()
  const connection = connectionSettings(async (method, _input, _timeout, signal) => {
    if (method === "connection.status")
      return {
        revision: 3,
        generation: 2,
        url: "https://loginom.example/app/",
        username: "analyst",
        folder: "/analyst",
        hasPassword: true,
        state: "ready",
      }
    if (method !== "connection.settings.check") throw new Error("Unexpected Host request")

    checking.resolve(signal)
    if (!signal) throw new Error("Expected a cancellation signal")
    signal.throwIfAborted()
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    })
  })
  const rpc = await diagnostics(models, connection)
  const result = rpc.status(
    { check: true },
    {
      signal: controller.signal,
      error: () => {
        throw new Error("Unexpected RPC error")
      },
    },
  )
  const forwarded = await checking.promise
  controller.abort()
  expect(forwarded).toBe(controller.signal)
  expect(await result).toMatchObject({ loginom: "failed" })
})

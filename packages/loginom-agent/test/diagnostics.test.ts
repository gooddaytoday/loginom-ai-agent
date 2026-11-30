import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DiagnosticsRpc } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { connectionSettings } from "../src/connection-settings"
import { diagnostics } from "../src/diagnostics"
import { ServiceHost, type Connection } from "../src/host"
import { temporaryData } from "./fixture/temporary-data"

const models = {
  transform: async () => ({ dispose: async () => {} }),
  list: async () => {
    throw new Error("No fixture model")
  },
}

test("the diagnostics report RPC redacts known credentials in configured model identifiers", async () => {
  await using profile = await temporaryData()
  const key = "fixture/+ key"
  await writeFile(join(profile.directory, "auth.json"), JSON.stringify({ test: { type: "api", key } }), { mode: 0o600 })
  const call = {
    signal: new AbortController().signal,
    error: () => {
      throw new Error("Unexpected RPC error")
    },
  }

  for (const [modelID, expected] of [
    [encodeURIComponent(key), "[redacted]"],
    [new URLSearchParams({ key }).toString().slice(4), "[redacted]"],
    [Buffer.from(key).toString("base64url"), "[redacted]"],
    [key, "[redacted]"],
    ["fixture-model", "test/fixture-model"],
  ]) {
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

    const result = await rpc.report({}, call)
    expect(await DiagnosticsRpc.methods.report.output["~standard"].validate(result)).toEqual({ value: result })
    expect(JSON.parse(result)).toMatchObject({ model: expected })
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

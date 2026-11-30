import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DiagnosticsRpc } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { connectionSettings } from "../src/connection-settings"
import { diagnostics } from "../src/diagnostics"
import { ServiceHost, type Connection } from "../src/host"

const models = {
  transform: async () => ({ dispose: async () => {} }),
  list: async () => {
    throw new Error("No fixture model")
  },
}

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

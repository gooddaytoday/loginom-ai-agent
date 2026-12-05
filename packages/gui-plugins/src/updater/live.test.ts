import { expect, test } from "bun:test"
import { createServer, request } from "node:http"
import { once } from "node:events"
import { Predicate } from "effect"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import type { Snapshot } from "@loginom-ai-agent/product/network-mode"
import { readUpdateBytes, readUpdateSettings, watchDesktopDownloads } from "../update-feed"

test.each([
  { change: "invalid file", text: '{' },
  { change: "device", text: '{"network":"device"}' },
  { change: "updates off", text: '{"updates":"off"}' },
])("the Desktop updater aborts an active download and refuses new checks after $change", async ({ text }) => {
  const started = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  let requests = 0

  const server = createServer((_request, reply) => {
    requests++
    reply.once("close", disconnected.resolve)
    reply.write("partial installer")
    started.resolve()
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")

  const address = server.address()

  if (!address || Predicate.isString(address)) throw Error("Expected a TCP fixture")
  const url = `http://127.0.0.1:${address.port}/installer`

  const file = "policy.json"
  let network: Snapshot = { mode: "online", policy: { kind: "absent", file } }

  try {
    const read = async () => {
      if (network.policy.kind === "invalid") return undefined

      return readUpdateSettings({
        policy: network.policy, network: network.mode, s3Path: file,
        feed: "https://updates.example.test/", github: null, preference: null,
      })
    }

    const selected = await read()

    if (!selected?.enabled) throw Error("No permitted source at startup")

    using watch = watchDesktopDownloads(read, selected, new AbortController().signal, true)
    const transfer = readUpdateBytes(url, () => request({ hostname: "127.0.0.1", port: address.port, path: "/installer" }),
      3_000, watch.signal)
    await Promise.race([started.promise, transfer])

    const policy = MachinePolicy.parse(text, file)
    network = { mode: policy.kind === "valid" ? policy.fields.network ?? "online" : "device", policy }
    // The active stream must close before a user requests another check.
    await expect(transfer).rejects.toThrow("LOGINOM_UPDATE_SOURCES_CHANGED")
    await disconnected.promise
    expect((await read())?.enabled ?? false).toBe(false)
    expect(requests).toBe(1)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

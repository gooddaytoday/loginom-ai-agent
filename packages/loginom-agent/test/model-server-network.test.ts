import { expect, test } from "bun:test"
import { once } from "node:events"
import { createServer, type ServerResponse } from "node:http"
import { connect } from "node:net"
import { Effect } from "effect"
import { modelServerFetch } from "../src/model-server-network"
import { modelServerHandlers } from "../src/model-server"

test("cancelling the model response closes the unfinished HTTP response", async () => {
  const response = Promise.withResolvers<ServerResponse>()
  const server = createServer((_request, reply) => {
    reply.write("first chunk")
    response.resolve(reply)
  })
  try {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw Error("Missing fixture server port")
    const result = await modelServerFetch(`http://127.0.0.1:${address.port}`)
    if (!result.body) throw Error("Missing fixture response body")
    const reader = result.body.getReader()
    expect(await reader.read()).toEqual({ value: Buffer.from("first chunk"), done: false })
    const reply = await response.promise
    const closed = once(reply, "close", { signal: AbortSignal.timeout(2000) })
    await reader.cancel()
    await closed
    expect(reply.writableEnded).toBe(false)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test.each([
  ["an escaped", 'fixture-"private"-key', "[redacted]"],
  ["a short", "a", "a"],
])("model server SSE keeps tool calls live with %s key", async (_label, key, expected) => {
  const delta = `data: ${JSON.stringify({
    id: "fixture",
    object: "chat.completion.chunk",
    created: 0,
    model: "alpha",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          content: "Считаю",
          tool_calls: [
            { index: 0, id: "call_fixture", type: "function", function: { name: "check", arguments: "{}" } },
          ],
        },
        finish_reason: null,
      },
    ],
  })}\r\n\r\n`
  const error = JSON.stringify({ error: { message: `Rejected ${key}` } })
  const prefix = '{"error":{"message":"Rejected '
  const split = prefix.length + 1
  const release = Promise.withResolvers<void>()
  const releaseRest = Promise.withResolvers<void>()
  const encoder = new TextEncoder()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      const body = new ReadableStream<Uint8Array>({
        async start(stream) {
          stream.enqueue(encoder.encode(delta))
          await release.promise
          stream.enqueue(encoder.encode(`data: ${error.slice(0, split)}`))
          await releaseRest.promise
          stream.enqueue(encoder.encode(`${error.slice(split)}\r\n\r\ndata: [DONE]\r\n\r\n`))
          stream.close()
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } })
    },
  })
  try {
    const reply = await modelServerFetch(server.url, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(3000),
    })
    if (!reply.body) throw new Error("Missing fixture response body")
    const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader()
    expect((await reader.read()).value).toBe(delta)
    release.resolve()

    const short = key === expected
    expect((await reader.read()).value).toBe(`data: ${prefix}${short ? key : ""}`)
    releaseRest.resolve()

    let rest = ""
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += chunk.value
    expect(rest).toBe(`${short ? "" : expected}"}}\r\n\r\ndata: [DONE]\r\n\r\n`)
  } finally {
    release.resolve()
    releaseRest.resolve()
    await server.stop(true)
  }
})

test("model server masks the key in a number and a field name without reformatting an HTTP error", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response('{ "12345678": 12345678 }\r\n', { status: 401 }),
  })
  try {
    const reply = await modelServerFetch(server.url, { headers: { Authorization: "Bearer 12345678" } })
    expect(reply.status).toBe(401)
    expect(await reply.text()).toBe('{ "[redacted]": [redacted] }\r\n')
  } finally {
    await server.stop(true)
  }
})

test("model server masks exact and mixed-case keys across chunks without changing other bytes", async () => {
  const key = 'fixture-éCHO-"key"'
  const head = Buffer.from('{"text":"ordinary fixture-écho ')
  const encoded = Buffer.from(JSON.stringify('FIXTURE-Écho-"KEY"').slice(1, -1))
  const split = encoded.indexOf(0xc3) + 1
  const release = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(new ReadableStream<Uint8Array>({
      async start(stream) {
        stream.enqueue(Buffer.concat([head, encoded.subarray(0, split)]))
        await release.promise
        stream.enqueue(encoded.subarray(split))
        stream.enqueue(Buffer.from(` ${JSON.stringify(key).slice(1, -1)}"}`))
        stream.close()
      },
    })),
  })
  try {
    const reply = await modelServerFetch(server.url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(3000) })
    if (!reply.body) throw Error("Missing fixture response body")
    const reader = reply.body.getReader()
    expect(await reader.read()).toEqual({ value: head, done: false })
    release.resolve()
    const chunks: Uint8Array[] = []
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) chunks.push(chunk.value)
    expect(Buffer.concat(chunks).toString()).toBe('[redacted] [redacted]"}')
  } finally {
    release.resolve()
    await server.stop(true)
  }
})

test("model server masks mixed-case keys that overlap exact keys in the byte stream", async () => {
  const key = "AaAaAaAa"
  const release = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(new ReadableStream<Uint8Array>({
      async start(stream) {
        stream.enqueue(Buffer.from("aAAa aAAaAaAa"))
        await release.promise
        stream.enqueue(Buffer.of(0x41))
        stream.enqueue(Buffer.from("a done"))
        stream.enqueue(Buffer.of(0xff))
        stream.close()
      },
    })),
  })
  try {
    const reply = await modelServerFetch(server.url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(3000) })
    if (!reply.body) throw Error("Missing fixture response body")
    const reader = reply.body.getReader()
    expect(await reader.read()).toEqual({ value: Buffer.from("aAAa "), done: false })
    release.resolve()
    const chunks: Uint8Array[] = []
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) chunks.push(chunk.value)
    expect(Buffer.concat(chunks)).toEqual(Buffer.concat([Buffer.from("[redacted] done"), Buffer.of(0xff)]))
  } finally {
    release.resolve()
    await server.stop(true)
  }
})

test("model server omits model IDs containing the key in another case before saving", async () => {
  const key = "fixture-secret"
  const models: string[] = []
  const handlers = modelServerHandlers({
    catalogAvailable: Effect.succeed(true),
    allowed: () => Effect.succeed(true),
    save: (id, provider) => Effect.sync(() => {
      models.push(...Object.keys(provider.models ?? {}))
      return id
    }),
    remove: () => Effect.succeed(undefined),
  })
  const result = await Effect.runPromise(handlers.save({
    address: "http://127.0.0.1:12345",
    key,
    models: ["ordinary", "fixture", "echo-FIXTURE-SECRET"],
  }))
  expect(result.ok).toBe(true)
  expect(models).toEqual(["ordinary", "fixture"])
})

test("the service proxy tunnels to the checked address unless NO_PROXY matches", async () => {
  const requests: string[] = []
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      requests.push(`${request.headers.get("host")}: ${request.headers.get("authorization")}`)
      return new Response("local fixture")
    },
  })
  const tunnels: string[] = []
  const sockets = new Set<ReturnType<typeof connect>>()
  const proxy = createServer().on("connect", (request, downstream) => {
    tunnels.push(`${request.url}: ${request.headers.authorization}`)
    if (request.url !== target.url.host) return downstream.destroy()
    const upstream = connect(Number(target.url.port), "127.0.0.1", () => {
      downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      downstream.pipe(upstream).pipe(downstream)
    })
    sockets.add(upstream)
    upstream.on("close", () => sockets.delete(upstream))
    upstream.on("error", () => downstream.destroy())
    downstream.on("close", () => upstream.destroy())
  })
  const { http_proxy, no_proxy } = process.env
  try {
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
    const listener = proxy.address()
    if (!listener || typeof listener === "string") throw new Error("Missing fixture proxy port")
    process.env.http_proxy = `http://127.0.0.1:${listener.port}`
    process.env.no_proxy = `127.0.0.1:${target.port === 1 ? 2 : 1}`
    const get = () =>
      modelServerFetch(target.url, {
        headers: { Authorization: "Bearer fixture" },
        signal: AbortSignal.timeout(2000),
      }).then((response) => response.text())
    expect(await get()).toBe("local fixture")
    expect(tunnels).toEqual([`${target.url.host}: undefined`])
    process.env.no_proxy = target.url.host
    expect(await get()).toBe("local fixture")
    expect(tunnels).toHaveLength(1)
    expect(requests).toEqual(Array.from({ length: 2 }, () => `${target.url.host}: Bearer fixture`))
    await expect(modelServerFetch("http://169.254.169.254/", { signal: AbortSignal.timeout(2000) })).rejects.toThrow(
      "Model server address is not allowed",
    )
    expect(tunnels).toHaveLength(1)
  } finally {
    if (http_proxy === undefined) delete process.env.http_proxy
    else process.env.http_proxy = http_proxy
    if (no_proxy === undefined) delete process.env.no_proxy
    else process.env.no_proxy = no_proxy
    for (const socket of sockets) socket.destroy()
    proxy.close()
    await target.stop(true)
  }
})

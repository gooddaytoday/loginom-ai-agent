import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createClientConnection, createData, type CreateDataInput } from "../src/solid"
import { OpenCode, type FormInfo, type OpenCodeEvent } from "../src/promise"

test.each(["reply", "cancel"])("a reconnect drops a form closed by %s while offline", async (action) => {
  const sessionID = "ses_reconnect"
  const formID = "form_offline"
  const location = { directory: "/project" }
  const form: FormInfo = {
    id: formID,
    sessionID,
    title: "Offline question",
    fields: [{ key: "answer", type: "string" }],
  }
  const formList = `/api/session/${sessionID}/form`
  const restored = { id: "evt_restored", created: 3, type: "server.connected", data: {} } satisfies OpenCodeEvent
  const created = {
    id: "evt_form",
    created: 2,
    type: "form.created",
    location,
    data: { form },
  } satisfies OpenCodeEvent
  const frame = (event: OpenCodeEvent) => `data: ${JSON.stringify(event)}\n\n`
  const ready = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<Response>()
  let online = false
  let pending = [form]
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === formList) return snapshot.promise
      if (path === `${formList}/${formID}/reply` || path === `${formList}/${formID}`) {
        pending = []
        return new Response(null, { status: 204 })
      }
      if (path !== "/api/event") return new Response(null, { status: 404 })

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder()
          if (!online) {
            controller.enqueue(encoder.encode(frame(connected) + frame(created)))
            controller.close()
            return
          }
          controller.enqueue(encoder.encode(frame(restored)))
          request.signal.addEventListener("abort", () => controller.error(request.signal.reason), { once: true })
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    },
  })

  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const ctx = createRoot((dispose) => {
    const connection = createClientConnection(api, {
      flushInterval: 16,
      reconnect: async () => {
        if (action === "reply") await api.session.form.reply({ sessionID, formID, answer: { answer: "Yes" } })
        else await api.session.form.cancel({ sessionID, formID })
        online = true
        return api
      },
      log: {
        info: (message) => {
          if (online && message === "event stream connected") ready.resolve()
        },
      },
      onEvent: (event) => {
        listeners.forEach((handler) => handler({ name: event.type, details: event }))
        if (event.id === restored.id) delivered.resolve()
      },
    })
    const data = createData({
      api: () => api,
      connection,
      directory: location.directory,
      onError: () => {},
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    })
    return { connection, data, dispose }
  })

  try {
    await ready.promise
    expect(ctx.connection.status()).toBe("connected")
    const refresh = ctx.data.session.form.sync(sessionID)
    await delivered.promise
    snapshot.resolve(Response.json({ data: pending }))
    await refresh
    expect(ctx.data.session.form.list(sessionID)).toEqual([])
  } finally {
    ctx.dispose()
  }
})

const connected = { id: "evt_connected", created: 1, type: "server.connected", data: {} } satisfies OpenCodeEvent

// One fake server whose event streams stay open until the test writes to them or the client aborts.
function server() {
  const encoder = new TextEncoder()
  const streams: {
    headers: Headers
    write: (text: string) => void
    close: () => void
    error: (reason: Error) => void
    aborted: boolean
  }[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const entry = {
        headers: request.headers,
        write: (text: string) => controller.enqueue(encoder.encode(text)),
        close: () => controller.close(),
        error: (reason: Error) => controller.error(reason),
        aborted: false,
      }
      const body = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value
        },
        cancel() {
          entry.aborted = true
        },
      })
      request.signal.addEventListener("abort", () => {
        entry.aborted = true
        controller.error(request.signal.reason)
      })
      streams.push(entry)
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    },
  })
  return { api, streams }
}

function setup(input: ReturnType<typeof server>, idleTimeout: number) {
  const events: OpenCodeEvent[] = []
  return createRoot((dispose) => ({
    events,
    dispose,
    connection: createClientConnection(input.api, {
      idleTimeout,
      flushInterval: 0,
      onEvent: (event) => events.push(event),
    }),
  }))
}

async function until(check: () => boolean, timeout = 2_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test("a stream that goes silent past the idle timeout is replaced", async () => {
  const fake = server()
  const ctx = setup(fake, 60)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    await until(() => fake.streams.length === 2)
    expect(fake.streams[0].aborted).toBe(true)
    expect(ctx.connection.internal.history().map((item) => item.data)).toContainEqual({
      status: "disconnected",
      attempt: 1,
      error: "Event stream stalled",
    })

    fake.streams[1].write(`data: ${JSON.stringify({ ...connected, id: "evt_connected_2" })}\n\n`)
    await until(() => ctx.connection.status() === "connected" && ctx.events.length === 2)
    expect(ctx.connection.error()).toBeUndefined()
  } finally {
    ctx.dispose()
  }
})

test("keepalive comments hold a quiet stream open", async () => {
  const fake = server()
  const ctx = setup(fake, 60)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    const heartbeat = setInterval(() => fake.streams[0].write(": heartbeat\n\n"), 20)
    await new Promise((resolve) => setTimeout(resolve, 250))
    clearInterval(heartbeat)

    expect(fake.streams).toHaveLength(1)
    expect(fake.streams[0].aborted).toBe(false)
    expect(ctx.connection.status()).toBe("connected")
    expect(ctx.events).toHaveLength(1)
  } finally {
    ctx.dispose()
  }
})

test("a forced resync replaces the stream immediately and only while connected", async () => {
  const fake = server()
  const ctx = setup(fake, 10_000)
  try {
    ctx.connection.internal.resync("too early")
    await until(() => fake.streams.length === 1)
    expect(fake.streams[0].aborted).toBe(false)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    const started = Date.now()
    ctx.connection.internal.resync("Network connection restored")
    await until(() => fake.streams.length === 2)
    expect(Date.now() - started).toBeLessThan(500)
    expect(fake.streams[0].aborted).toBe(true)
    expect(ctx.connection.internal.history().map((item) => item.data)).toContainEqual({
      status: "disconnected",
      attempt: 1,
      error: "Network connection restored",
    })
    fake.streams[1].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")
  } finally {
    ctx.dispose()
  }
})

test.each([
  ["closes", (stream: ReturnType<typeof server>["streams"][number]) => stream.close(), "Event stream disconnected"],
  [
    "fails",
    (stream: ReturnType<typeof server>["streams"][number]) => stream.error(new Error("contract failure")),
    "Transport: contract failure",
  ],
])("a stream the server %s reconnects and reports the disconnect", async (_name, end, message) => {
  const fake = server()
  const ctx = setup(fake, 10_000)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    end(fake.streams[0])
    await until(() => ctx.connection.status() === "reconnecting")
    expect(ctx.connection.error()).toBe(message)
    await until(() => fake.streams.length === 2)
  } finally {
    ctx.dispose()
  }
})

test("a reconnect does not ask the volatile event stream to replay", async () => {
  const fake = server()
  const ctx = setup(fake, 10_000)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    fake.streams[0].write(`id: timeline-event-7\ndata: ${JSON.stringify({ ...connected, id: "evt_2" })}\n\n`)
    await until(() => ctx.events.length === 2)

    fake.streams[0].error(new Error("retry with event id"))
    await until(() => fake.streams.length === 2)
    expect(fake.streams[1].headers.get("last-event-id")).toBeNull()
  } finally {
    ctx.dispose()
  }
})

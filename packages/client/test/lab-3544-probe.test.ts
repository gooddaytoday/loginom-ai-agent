import { expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import { isServer } from "solid-js/web"
import { OpenCode, type FormInfo, type OpenCodeEvent, type PermissionRequest } from "../src/promise"
import { createClientConnection, createData, type CreateDataInput } from "../src/solid"

const sessionID = "ses_review"
const directory = "/review"
const location = { directory, project: { id: "proj_review", directory, canonical: directory } }
const session = {
  id: sessionID,
  projectID: location.project.id,
  location,
  title: "Новый разговор",
  time: { created: 1, updated: 1 },
}
const form: FormInfo = { id: "form_review", sessionID, title: "Вопрос", fields: [{ key: "answer", type: "string" }] }
const permission: PermissionRequest = { id: "perm_review", sessionID, action: "write", resources: ["report.md"] }
const oldHandshake = { id: "evt_old", created: 1, type: "server.connected", data: {} } satisfies OpenCodeEvent
const newHandshake = { id: "evt_new", created: 4, type: "server.connected", data: {} } satisfies OpenCodeEvent
const formCreated = {
  id: "evt_form",
  created: 2,
  type: "form.created",
  location,
  data: { form },
} satisfies OpenCodeEvent
const permissionAsked = {
  id: "evt_perm",
  created: 3,
  type: "permission.asked",
  location,
  data: permission,
} satisfies OpenCodeEvent
const sessionCreated = {
  id: "evt_session",
  created: 2,
  type: "session.created",
  location,
  durable: { aggregateID: sessionID, seq: 1, version: 1 },
  data: { sessionID, projectID: location.project.id, location, slug: "review", version: "2.3.0" },
} satisfies OpenCodeEvent
const referenceChanged = {
  id: "evt_ref",
  created: 2,
  type: "reference.updated",
  location,
  data: {},
} satisfies OpenCodeEvent
const frame = (event: OpenCodeEvent) => `data: ${JSON.stringify(event)}\n\n`
type Mode = "normal" | "stalled"

async function eventually(predicate: () => boolean) {
  const deadline = Date.now() + 1_000
  while (!predicate() && Date.now() < deadline) await new Promise<void>((done) => setTimeout(done, 2))
}

function setup(previous: OpenCodeEvent[], mode: Mode = "normal") {
  const snapshot = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  const afterClose = Promise.withResolvers<void>()
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = []
  const reads: string[] = []
  const statuses: string[] = []
  const events: string[] = []
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const encoder = new TextEncoder()
  let connections = 0
  let requestsClosed = false
  let references = [{ name: "Старый", path: "/review/old", source: { type: "local", path: "/review/old" } }]
  const api = OpenCode.make({
    baseUrl: "http://review.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      reads.push(path)
      if (path === "/api/session/active") return Response.json({ data: {} })
      if (path === `/api/session/${sessionID}`) return Response.json({ data: session })
      if (path === "/api/reference") return Response.json({ location, data: references })
      if (path === `/api/session/${sessionID}/form` || path === `/api/session/${sessionID}/permission`) {
        const response = requestsClosed ? [] : [path.endsWith("form") ? form : permission]
        await snapshot.promise
        return Response.json({ data: response })
      }
      if (path !== "/api/event") return new Response(null, { status: 404 })
      const first = ++connections === 1
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller)
            controller.enqueue(
              encoder.encode(first ? [oldHandshake, ...previous].map(frame).join("") : frame(newHandshake)),
            )
            if (first && mode === "normal") controller.close()
            // The first stalled response intentionally ignores an AbortSignal and never completes its pending reader.
            if (!first)
              request.signal.addEventListener("abort", () => controller.error(request.signal.reason), { once: true })
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  return createRoot((dispose) => {
    const transport = createClientConnection(api, {
      flushInterval: 16,
      idleTimeout: mode === "stalled" ? 65 : undefined,
      reconnect: async () => {
        requestsClosed = true
        afterClose.resolve()
        return api
      },
      onEvent(event) {
        events.push(event.id)
        listeners.forEach((handler) => handler({ name: event.type, details: event }))
        if (event.id === newHandshake.id) delivered.resolve()
      },
    })
    const data = createData({
      api: () => api,
      connection: transport,
      directory,
      onError: () => {},
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    })
    let hydration: Promise<void> | undefined
    let readyCount = 0
    const reconnected = Promise.withResolvers<void>()
    createEffect(() => {
      const status = transport.status()
      statuses.push(status)
      if (status === "connected" && ++readyCount === 2) {
        hydration = Promise.all([data.session.form.sync(sessionID), data.session.permission.sync(sessionID)]).then(
          () => {},
        )
        reconnected.resolve()
      }
    })
    return {
      data,
      transport,
      reads,
      statuses,
      events,
      reconnected,
      delivered,
      afterClose,
      finishHydration() {
        snapshot.resolve()
        return hydration
      },
      setReferences(next: typeof references) {
        references = next
      },
      dispose() {
        dispose()
        if (mode === "stalled") controllers[0]?.close()
        snapshot.resolve()
      },
    }
  })
}

const browserTest = test.skipIf(isServer)

browserTest.each([
  { name: "form", event: formCreated },
  { name: "permission", event: permissionAsked },
])("reconnect clears an offline-resolved $name", async ({ name, event }) => {
  const probe = setup([event])
  try {
    await probe.reconnected.promise
    await probe.delivered.promise
    await probe.finishHydration()
    const result =
      name === "form" ? probe.data.session.form.list(sessionID) : probe.data.session.permission.list(sessionID)
    expect(result).toEqual([])
  } finally {
    probe.dispose()
  }
})

browserTest("reconnect preserves a queued session.created and hydrates the new idle session", async () => {
  const probe = setup([sessionCreated])
  try {
    await probe.reconnected.promise
    await probe.delivered.promise
    expect(probe.reads).toContain(`/api/session/${sessionID}`)
    await eventually(() => probe.data.session.get(sessionID)?.title === session.title)
    expect(probe.data.session.get(sessionID)?.title).toBe(session.title)
  } finally {
    probe.dispose()
  }
})

browserTest("reconnect applies a queued update to the already-read reference list", async () => {
  const probe = setup([referenceChanged])
  try {
    await probe.data.location.reference.sync({ directory })
    await probe.afterClose.promise
    probe.setReferences([{ name: "Новый", path: "/review/new", source: { type: "local", path: "/review/new" } }])
    await probe.reconnected.promise
    await probe.delivered.promise
    expect(probe.reads.filter((item) => item === "/api/reference")).toHaveLength(2)
    await eventually(() => probe.data.location.reference.list({ directory })?.[0]?.name === "Новый")
    expect(probe.data.location.reference.list({ directory })?.map((item) => item.name)).toEqual(["Новый"])
  } finally {
    probe.dispose()
  }
})

browserTest("the idle watchdog replaces a stream whose pending read never settles", async () => {
  const probe = setup([formCreated, permissionAsked], "stalled")
  try {
    await probe.reconnected.promise
    await probe.delivered.promise
    expect(probe.statuses).toEqual(["connecting", "connected", "reconnecting", "connected"])
    expect(probe.events).toEqual(["evt_old", "evt_form", "evt_perm", "evt_new"])
    expect(probe.transport.error()).toBeUndefined()
  } finally {
    probe.dispose()
  }
})

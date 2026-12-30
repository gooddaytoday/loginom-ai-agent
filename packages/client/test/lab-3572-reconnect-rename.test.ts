import { expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import { isServer } from "solid-js/web"
import { OpenCode, type OpenCodeEvent } from "../src/promise"
import { createClientConnection, createData, type CreateDataInput } from "../src/solid"

test.skipIf(isServer)("keeps the title fetched after an ordinary SSE reconnect", async () => {
  const sessionID = "ses_review"
  const directory = "/review"
  const location = { directory, project: { id: "proj_review", directory, canonical: directory } }
  const initialTitle = "Original conversation title"
  const staleTitle = "Title sent by the old event stream"
  const latestTitle = "Title saved while disconnected"
  const rename = {
    id: "evt_rename",
    type: "session.renamed",
    created: 2,
    location,
    durable: { aggregateID: sessionID, seq: 1, version: 1 },
    data: { sessionID, title: staleTitle },
  } satisfies OpenCodeEvent

  const encoder = new TextEncoder()
  const frame = (event: OpenCodeEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
  const firstHandshake = Promise.withResolvers<void>()
  const nextHandshake = Promise.withResolvers<void>()
  const oldEventStatus = Promise.withResolvers<string>()
  const snapshotApplied = Promise.withResolvers<void>()
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const returnedTitles: string[] = []
  let titleOnServer = initialTitle
  let oldStream: ReadableStreamDefaultController<Uint8Array> | undefined
  let streams = 0

  const api = OpenCode.make({
    baseUrl: "http://review.local",
    async fetch(input, init) {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === `/api/session/${sessionID}`) {
        returnedTitles.push(titleOnServer)
        return Response.json({
          data: {
            id: sessionID,
            projectID: location.project.id,
            location,
            title: titleOnServer,
            time: { created: 1, updated: titleOnServer === latestTitle ? 3 : 1 },
          },
        })
      }
      if (path === "/api/session/active") return Response.json({ data: {} })
      if (path !== "/api/event") return new Response(null, { status: 404 })

      const id = ++streams
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(frame({ id: `evt_connected_${id}`, created: id, type: "server.connected", data: {} }))
          if (id === 1) oldStream = controller
          else request.signal.addEventListener("abort", () => controller.error(request.signal.reason), { once: true })
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    },
  })

  const scope = createRoot((dispose) => {
    const connection = createClientConnection(api, {
      flushInterval: 16,
      onEvent(event) {
        listeners.forEach((handler) => handler({ name: event.type, details: event }))
        if (event.id === "evt_connected_1") firstHandshake.resolve()
        if (event.id === "evt_connected_2") nextHandshake.resolve()
        if (event.id === rename.id) oldEventStatus.resolve(connection.status())
      },
    })
    const data = createData({
      api: () => api,
      connection,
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

    let seen = 0
    createEffect(() => {
      if (connection.status() === "connected" && ++seen === 2)
        void data.session.sync(sessionID).then(snapshotApplied.resolve, snapshotApplied.reject)
    })
    return { data, dispose }
  })

  try {
    await firstHandshake.promise
    await scope.data.session.sync(sessionID)
    expect(scope.data.session.get(sessionID)?.title).toBe(initialTitle)
    expect(oldStream).toBeDefined()
    oldStream?.enqueue(frame(rename))
    oldStream?.close()
    titleOnServer = latestTitle
    expect(await oldEventStatus.promise).toBe("reconnecting")
    await snapshotApplied.promise
    await nextHandshake.promise
    expect(returnedTitles).toEqual([initialTitle, latestTitle])
    expect(scope.data.session.get(sessionID)?.title).toBe(latestTitle)
  } finally {
    scope.dispose()
  }
})

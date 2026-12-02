import { expect } from "bun:test"
import { Session } from "@opencode/schema/session"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const SessionsResponse = Schema.Struct({
  data: Schema.Array(Schema.toEncoded(Session.Info)),
  cursor: Schema.Struct({ next: Schema.NullOr(Schema.String) }),
})

const makeRequest = Effect.fn(function* () {
  const handler = yield* ServerFetch.make({
    app: { version: "test" },
    database: { path: ":memory:" },
    fs: { filewatcher: false },
    models: { fetch: false },
  })
  return (path: string, method: string, body?: unknown, status = method === "PATCH" ? 204 : 200) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://opencode.local${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      expect(response.status).toBe(status)
      return response.status === 204 ? undefined : response.json()
    })
})

it.live("updates session metadata through PATCH", () =>
  Effect.gen(function* () {
    const request = yield* makeRequest()
    const created = Schema.decodeUnknownSync(SessionResponse)(
      yield* request("/api/session", "POST", { metadata: { source: "create", stale: true } }),
    )
    yield* request(`/api/session/${created.data.id}`, "PATCH", { metadata: { source: "patch" } })
    const updated = Schema.decodeUnknownSync(SessionResponse)(yield* request(`/api/session/${created.data.id}`, "GET"))

    expect(updated.data.metadata).toEqual({ source: "patch" })
  }).pipe(Effect.scoped),
)

it.live("archives and unarchives a session through PATCH", () =>
  Effect.gen(function* () {
    const request = yield* makeRequest()
    const created = Schema.decodeUnknownSync(SessionResponse)(yield* request("/api/session", "POST", {}))
    const get = () =>
      request(`/api/session/${created.data.id}`, "GET").pipe(
        Effect.map((body) => Schema.decodeUnknownSync(SessionResponse)(body).data),
      )
    const listed = (archived: boolean) =>
      request(`/api/session?archived=${archived}`, "GET").pipe(
        Effect.map((body) => Schema.decodeUnknownSync(SessionsResponse)(body).data.map((item) => item.id)),
      )

    yield* request(`/api/session/${created.data.id}`, "PATCH", { archived: true })
    expect((yield* get()).time.archived).toBeNumber()
    expect(yield* listed(true)).toContain(created.data.id)
    expect(yield* listed(false)).not.toContain(created.data.id)

    yield* request(`/api/session/${created.data.id}`, "PATCH", { archived: false })
    expect((yield* get()).time.archived).toBeUndefined()
    expect(yield* listed(false)).toContain(created.data.id)
  }).pipe(Effect.scoped),
)

it.live("checked DELETE rejects changed trees and removes exactly the confirmed descendants", () =>
  Effect.gen(function* () {
    const request = yield* makeRequest()
    const create = (parentID?: string) =>
      request("/api/session", "POST", { parentID }).pipe(
        Effect.map((body) => Schema.decodeUnknownSync(SessionResponse)(body).data.id),
      )
    const root = yield* create()
    const archived = yield* create(root)
    const sibling = yield* create(root)
    const grandchild = yield* create(archived)
    const unrelated = yield* create()
    yield* request(`/api/session/${archived}`, "PATCH", { archived: true })

    const children = `/api/session?parentID=${root}&limit=1`
    const first = Schema.decodeUnknownSync(SessionsResponse)(yield* request(children, "GET"))
    if (!first.cursor.next) throw new Error("Missing child page cursor")

    const second = Schema.decodeUnknownSync(SessionsResponse)(
      yield* request(`${children}&cursor=${encodeURIComponent(first.cursor.next)}`, "GET"),
    )
    expect(first.data).toHaveLength(1)
    expect(second.data).toHaveLength(1)
    expect(new Set([...first.data, ...second.data].map((item) => item.id))).toEqual(new Set([archived, sibling]))
    expect([...first.data, ...second.data].find((item) => item.id === archived)?.time.archived).toBeNumber()
    const nested = Schema.decodeUnknownSync(SessionsResponse)(
      yield* request(`/api/session?parentID=${archived}`, "GET"),
    )
    expect(nested.data.map((item) => item.id)).toEqual([grandchild])

    const url = `/api/experimental/session/${root}/tree`
    const { sessionIDs: confirmedSessionIDs } = Schema.decodeUnknownSync(
      Schema.Struct({ sessionIDs: Schema.Array(Schema.String) }),
    )(yield* request(url, "GET"))
    expect(new Set(confirmedSessionIDs)).toEqual(new Set([root, archived, sibling, grandchild]))
    const added = yield* create(grandchild)
    yield* request(`/api/session/${added}`, "PATCH", { archived: true })
    yield* request(url, "DELETE", {}, 400)
    expect(yield* request(url, "DELETE", { confirmedSessionIDs }, 409)).toMatchObject({
      _tag: "ConflictError",
      resource: root,
    })
    expect(
      yield* request(url, "DELETE", { confirmedSessionIDs: [...confirmedSessionIDs, added, unrelated] }, 409),
    ).toMatchObject({ _tag: "ConflictError", resource: root })

    for (const id of [...confirmedSessionIDs, added, unrelated]) yield* request(`/api/session/${id}`, "GET")

    yield* request(url, "DELETE", { confirmedSessionIDs: [added, ...confirmedSessionIDs] }, 204)

    for (const id of [...confirmedSessionIDs, added]) yield* request(`/api/session/${id}`, "GET", undefined, 404)

    yield* request(`/api/session/${unrelated}`, "GET")

    const legacyChild = yield* create(unrelated)
    yield* request(`/api/session/${unrelated}`, "DELETE", undefined, 204)
    yield* request(`/api/session/${legacyChild}`, "GET", undefined, 404)
  }).pipe(Effect.scoped),
)

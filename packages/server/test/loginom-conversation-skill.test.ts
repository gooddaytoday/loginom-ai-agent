import { expect } from "bun:test"
import path from "node:path"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { ServerFetch } from "../src/fetch"
import { serveRoutes } from "./fixture/routes"

const readSession = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }))
const readFork = Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Struct({ sessionID: Schema.String }) }))
const readSessions = Schema.decodeUnknownSync(
  Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
)

it.live("draft forks are hidden immediately and discarded on server restart", () =>
  Effect.gen(function* () {
    const { path: root } = yield* tmpdirScoped()
    const options = {
      database: { path: path.join(root, "sessions.sqlite") },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
      pluginPackages: false,
      resumeTurns: false,
      fetch: () => Promise.reject(new Error("Outbound HTTP disabled in the draft-fork test")),
    }

    const { copy, source, ordinary, archived, messages } = yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* serveRoutes(options)
        yield* server.pluginsLoaded(root)
        const request = requests(server.handler)
        const source = readSession(yield* request("/api/session", { location: { directory: root } })).data.id
        const archived = readSession(yield* request("/api/session", { location: { directory: root } })).data.id
        yield* request(`/api/session/${archived}`, { archived: true }, "PATCH", 204)
        yield* request(`/api/session/${source}/agent`, { agent: "plan" }, "POST", 204)
        const messages = yield* request(`/api/session/${source}/message`)
        expect(messages).toMatchObject({ data: [{ type: "agent-switched" }] })

        const stream = yield* Effect.promise(() =>
          server.handler(
            new Request("http://localhost/api/event?types=session.forked", {
              signal: AbortSignal.timeout(10_000),
            }),
          ),
        )
        expect(stream.status).toBe(200)
        if (!stream.body) throw new Error("Missing event stream")
        const reader = stream.body.getReader()
        const connected = yield* Effect.promise(() => reader.read())
        expect(new TextDecoder().decode(connected.value)).toContain("server.connected")

        const rpc = new URL("/api/rpc/loginom.conversation-skill/fork", "http://localhost")
        rpc.searchParams.set("location[directory]", root)
        const copy = readFork(
          yield* request(rpc.href, { input: { sessionID: source } }, "POST", 200, { "x-opencode-session": source }),
        ).output.sessionID
        const ordinary = readSession(yield* request(`/api/session/${source}/fork`, {})).data.id
        const events = yield* Effect.promise(() => readThrough(reader, ordinary))
        expect(events).toContain(ordinary)
        expect(events).not.toContain(copy)
        expect(
          readSessions(yield* request("/api/session"))
            .data.map(({ id }) => id)
            .sort(),
        ).toEqual([source, ordinary, archived].sort())
        expect(readSessions(yield* request("/api/session?archived=true")).data).toEqual([{ id: archived }])
        yield* request(`/api/session/${copy}`)

        return { copy, source, ordinary, archived, messages }
      }),
    )

    const restarted = yield* ServerFetch.make(options)
    const request = requests(restarted)
    yield* request(`/api/session/${copy}`, undefined, "GET", 404)
    yield* request(`/api/session/${ordinary}`)
    yield* request(`/api/session/${archived}`)
    expect(yield* request(`/api/session/${source}/message`)).toEqual(messages)
  }).pipe(Effect.scoped),
)

function requests(handler: (request: Request) => Promise<Response>) {
  return (
    url: string,
    input?: object,
    method = input ? "POST" : "GET",
    status = 200,
    headers?: Record<string, string>,
  ) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(new URL(url, "http://localhost"), {
          method,
          headers: { ...(input && { "content-type": "application/json" }), ...headers },
          body: input && JSON.stringify(input),
        }),
      )
      expect(response.status).toBe(status)

      return status === 204 ? undefined : JSON.parse(await response.text())
    })
}

async function readThrough(reader: ReadableStreamDefaultReader<Uint8Array>, id: string) {
  const decoder = new TextDecoder()
  let received = ""

  try {
    while (!received.includes(id)) {
      const chunk = await reader.read()
      if (chunk.done) break
      received += decoder.decode(chunk.value, { stream: true })
    }
    return received
  } finally {
    await reader.cancel()
  }
}

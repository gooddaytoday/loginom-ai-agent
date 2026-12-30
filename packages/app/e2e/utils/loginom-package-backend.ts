import { Effect } from "effect"
import { serveRoutes } from "../../../server/test/fixture/routes"

const renderer = process.argv[2]

if (!renderer || !process.send) throw new Error("Expected an isolated package fixture process")

const disconnected = Promise.withResolvers<void>()

process.once("disconnect", disconnected.resolve)

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const routes = yield* serveRoutes({
        app: { version: "2.3.0", channel: "dev" },
        database: { path: ":memory:" },
        config: { project: false, claude: false },
        models: { fetch: false, snapshot: false },
        fs: { filewatcher: false, fff: false },
        pluginPackages: false,
        fetch: () => Promise.reject(new Error("Unexpected upstream request in the local package fixture")),
      })

      const server = yield* Effect.acquireRelease(
        Effect.sync(() => Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const url = new URL(request.url)

            if (url.pathname.startsWith("/api/")) return routes.handler(request)

            // Serve the production renderer on the API's origin with the browser cache enabled.
            return fetch(new URL(url.pathname + url.search, renderer))
          },
        })),
        (server) => Effect.promise(() => server.stop(true)),
      )

      process.send?.(server.url.origin)
      yield* Effect.promise(() => disconnected.promise)
    }),
  ),
)

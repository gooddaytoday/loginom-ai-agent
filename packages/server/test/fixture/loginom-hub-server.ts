import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Effect } from "effect"
import { testCatalog } from "../../../loginom-agent/test/fixture/hub"
import { serveRoutes } from "./routes"

const [root, model] = Bun.argv.slice(2)
if (!root || model !== "test/hub" || !process.send) throw new Error("Expected an isolated Hub test profile")
const closed = Promise.withResolvers<void>()
process.once("disconnect", closed.resolve)

const build = testCatalog(join(root, "hub-versions.sqlite"))
await build(1)
const valid = await build(2)
const broken = await build(3)
const foreign = await build(4, { foreignVerifiedKey: true })
const recovered = await build(5)
const revoked = await build(6, {
  revoked: [{ tier: "verified", id: "review-columns", versions: ["1.2.0"], reason: "Withdrawn", date: "2026-11-18" }],
})
const restored = await build(7)
const withdrawnCommunity = await build(8, {
  revoked: [{ tier: "community", id: "clean-data", versions: ["1.2.0"], reason: "Withdrawn", date: "2026-11-18" }],
})
broken.files.set("metadata/3.verified.json", Buffer.from("damaged"))
const damagedArchive = new Map(withdrawnCommunity.files)
const damagedRevocations = new Map(withdrawnCommunity.files)
for (const path of withdrawnCommunity.files.keys()) {
  if (path.startsWith("targets/loginom/describe-metrics/")) damagedArchive.set(path, Buffer.from("damaged"))
  if (path.endsWith(".revoked.json")) damagedRevocations.set(path, Buffer.from("damaged"))
}
const community = build.entries.find(({ item }) => item.id === "clean-data")
const reviewed = build.entries.find(({ item }) => item.id === "review-columns")
if (!community || !reviewed || !("review" in reviewed.item)) throw new Error("Missing lifecycle fixture entries")
const unrelated = build.entries.filter(({ item }) => item.id !== "clean-data")
const communityUpdate = {
  ...community,
  item: { ...community.item, version: "1.3.0", needs: { internet: true, loginom: false } },
  files: { "SKILL.md": Buffer.from("HUB_UPDATED_SKILL\nCheck changed values.\n") },
}
const update = await build(9, { entries: [...build.entries, communityUpdate] })
const missingPrevious = await build(10, { entries: [...unrelated, communityUpdate] })
const promotion = await build(11, {
  entries: [...unrelated, {
    ...communityUpdate,
    tier: "verified",
    item: { ...communityUpdate.item, review: reviewed.item.review },
  }],
  revoked: [{
    tier: "community", id: "clean-data", versions: ["1.2.0", "1.3.0"], reason: "Withdrawn", date: "2026-11-18",
  }],
})

const releases = new Map([
  ["recovered", recovered.files],
  ["broken", broken.files],
  ["foreign", foreign.files],
  ["rollback", valid.files],
  ["revoked", revoked.files],
  ["restored", restored.files],
  ["withdrawn-community", withdrawnCommunity.files],
  ["damaged-archive", damagedArchive],
  ["damaged-revocations", damagedRevocations],
  ["update", update.files],
  ["missing-previous", missingPrevious.files],
  ["promotion", promotion.files],
])

const resources = join(root, "resources")
const directory = join(root, "workspace")
const otherDirectory = join(root, "other-workspace")
await Promise.all([
  mkdir(join(resources, "hub"), { recursive: true }),
  mkdir(directory, { recursive: true }),
  mkdir(otherDirectory, { recursive: true }),
])
await writeFile(join(resources, "hub", "root.json"), valid.root)
process.env.LOGINOM_AI_AGENT_RESOURCES = resources

let files = valid.files
let requests = 0
const hub = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname
    const release = releases.get(path.slice("/fixture/".length))
    if (path.startsWith("/fixture/") && request.method === "POST" && release) {
      files = release
      return new Response(null, { status: 204 })
    }
    if (path === "/fixture/requests") return Response.json(requests)
    requests++
    const bytes = files.get(path.slice(1))
    return bytes ? new Response(Buffer.from(bytes)) : new Response(null, { status: 404 })
  },
})

const networkFetch = globalThis.fetch
globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin === "https://hub.loginom.ai") return networkFetch(new URL(url.pathname, hub.url), init)
  if (url.origin === hub.url.origin) return networkFetch(input, init)
  return Promise.reject(new Error("Unexpected request outside the Hub fixture"))
}, networkFetch)

try {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const routes = yield* serveRoutes({
          app: { channel: "dev", version: "test" },
          database: { path: join(root, "sessions.sqlite") },
          models: { fetch: false, snapshot: false },
          fs: { filewatcher: false, fff: false },
          pluginPackages: false,
          config: {
            project: false,
            content: JSON.stringify({
              model,
              providers: {
                test: {
                  package: "@opencode/ai/providers/openai-compatible",
                  settings: { apiKey: "fixture", baseURL: new URL("v1", hub.url).href },
                  models: { hub: { name: "Hub fixture" } },
                },
              },
            }),
          },
        })
        yield* routes.pluginsLoaded(directory)
        yield* routes.pluginsLoaded(otherDirectory)
        const api = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => routes.handler(request) })
        try {
          process.send?.({
            rpc: new URL("api/rpc/loginom.hub-catalog/list", api.url).href,
            hub: hub.url.href,
            directory,
            otherDirectory,
          })
          yield* Effect.promise(() => closed.promise)
        } finally {
          yield* Effect.promise(() => api.stop(true))
        }
      }),
    ),
  )
} finally {
  globalThis.fetch = networkFetch
  await hub.stop(true)
}

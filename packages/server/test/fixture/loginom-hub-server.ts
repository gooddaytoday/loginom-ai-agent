import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Effect } from "effect"
import { Global } from "@opencode/util/global"
import { makeHubBundle, offlineCatalog } from "../../../loginom-agent/test/fixture/hub-bundle"
import { testCatalog } from "../../../loginom-agent/test/fixture/hub"
import { serveRoutes } from "./routes"

const [root, model, contour, channel = "dev"] = Bun.argv.slice(2)
if (!root || model !== "test/hub" || !process.send) throw new Error("Expected an isolated Hub test profile")
const closed = Promise.withResolvers<void>()
process.once("disconnect", closed.resolve)

const build = testCatalog(join(root, "hub-versions.sqlite"))
const futureSkills = [{
  tier: "loginom",
  item: {
    id: "future-skill",
    version: "1.0.0",
    kind: "skill",
    title: "Требует новую версию",
    summary: "Навык для новой версии приложения",
    description: "Проверка совместимости файла",
    publisher: "Loginom",
    needs: { internet: false, loginom: false },
    requires: { agent: ">=99.0.0" },
  },
  files: { "SKILL.md": Buffer.from("Future instructions.") },
}] as const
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
const future = await build(9, { entries: futureSkills })
broken.files.set("metadata/3.verified.json", Buffer.from("damaged"))
const damagedArchive = new Map(withdrawnCommunity.files)
const damagedRevocations = new Map(withdrawnCommunity.files)
for (const path of withdrawnCommunity.files.keys()) {
  if (path.startsWith("targets/loginom/describe-metrics/")) damagedArchive.set(path, Buffer.from("damaged"))
  if (path.endsWith(".revoked.json")) damagedRevocations.set(path, Buffer.from("damaged"))
}
const releases = new Map([
  ["recovered", recovered.files],
  ["incompatible", future.files],
  ["broken", broken.files],
  ["foreign", foreign.files],
  ["rollback", valid.files],
  ["revoked", revoked.files],
  ["restored", restored.files],
  ["withdrawn-community", withdrawnCommunity.files],
  ["damaged-archive", damagedArchive],
  ["damaged-revocations", damagedRevocations],
])

const buildOffline = offlineCatalog(join(root, "offline-versions.sqlite"), 20)
const older = await buildOffline(1)
const offline = await buildOffline(2)
const expired = await buildOffline(3, { now: new Date(Date.now() - 3 * 86_400_000) })
const incompatible = await buildOffline(4, { entries: futureSkills })
const foreignOffline = await offlineCatalog(join(root, "foreign-versions.sqlite"), 20)(1)
const bundles = new Map([
  ["one", await makeHubBundle(offline.files, ["describe-metrics"])],
  ["older", await makeHubBundle(older.files, ["describe-metrics"])],
  ["many", await makeHubBundle(offline.files, ["describe-metrics", "review-columns", "clean-data", "check-sales"])],
  ["tampered", await makeHubBundle(offline.files, ["describe-metrics"], (path, bytes) =>
    path.endsWith(".zip") ? Buffer.from("tampered archive") : bytes)],
  ["expired", await makeHubBundle(expired.files, ["describe-metrics"])],
  ["foreign", await makeHubBundle(foreignOffline.files, ["describe-metrics"])],
  ["incompatible", await makeHubBundle(incompatible.files, ["future-skill"])],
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
await writeFile(join(resources, "hub", "offline-root.json"), offline.root)
process.env.LOGINOM_AI_AGENT_RESOURCES = resources
if (contour === "device") {
  await mkdir(Global.Path.config, { recursive: true })
  await writeFile(join(Global.Path.config, "loginom-ai-agent.json"), '{"network":"device"}')
  process.env.LOGINOM_AI_AGENT_CONFIG_DIR = Global.Path.config
}

let files = valid.files
const hub = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname
    if (path.startsWith("/bundle/")) {
      const file = bundles.get(path.slice("/bundle/".length))
      return file ? new Response(file) : new Response(null, { status: 404 })
    }
    const release = releases.get(path.slice("/fixture/".length))
    if (path.startsWith("/fixture/") && request.method === "POST" && release) {
      files = release
      return new Response(null, { status: 204 })
    }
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
          app: { channel, version: "0.5.0" },
          database: { path: ":memory:" },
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

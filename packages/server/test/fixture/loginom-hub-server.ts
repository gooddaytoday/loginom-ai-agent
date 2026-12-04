import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Global } from "@opencode/util/global"
import { Effect, Schema } from "effect"
import { ServiceHost } from "../../../loginom-agent/src/host"
import { makeHubBundle, offlineCatalog } from "../../../loginom-agent/test/fixture/hub-bundle"
import { scenario, testCatalog } from "../../../loginom-agent/test/fixture/hub"
import { buildNodeHost } from "../../../loginom-host/script/build-node-host"
import { Loginom } from "../../../loginom-host/src/loginom"
import { loginomConnectionFixture } from "../../../loginom-host/test/fixtures/loginom-connection"
import { serveRoutes } from "./routes"

const [root, model, contour, channel = "dev", includeScenario] = Bun.argv.slice(2)
if (!root || model !== "test/hub" || !process.send) throw new Error("Expected an isolated Hub test profile")
const closed = Promise.withResolvers<void>()
process.once("disconnect", closed.resolve)

const packageFile = new URL("../../../loginom-host/test/fixtures/package-docs/demo.lgp", import.meta.url)
const packageBytes = includeScenario ? await readFile(packageFile) : undefined
const build = testCatalog(join(root, "hub-versions.sqlite"), packageBytes)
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
const withdrawnScenario = await build(9, {
  revoked: [{ tier: "loginom", id: scenario.id, versions: [scenario.version], reason: "Withdrawn", date: "2026-11-18" }],
})
const future = await build(10, { entries: futureSkills })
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
const update = await build(11, { entries: [...build.entries, communityUpdate] })
const missingPrevious = await build(12, { entries: [...unrelated, communityUpdate] })
const promotion = await build(13, {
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
  ["incompatible", future.files],
  ["broken", broken.files],
  ["foreign", foreign.files],
  ["rollback", valid.files],
  ["revoked", revoked.files],
  ["restored", restored.files],
  ["withdrawn-community", withdrawnCommunity.files],
  ["damaged-archive", damagedArchive],
  ["damaged-revocations", damagedRevocations],
  ["withdrawn-scenario", withdrawnScenario.files],
  ["update", update.files],
  ["missing-previous", missingPrevious.files],
  ["promotion", promotion.files],
])

const uploadDirectory = join(root, "loginom-uploads")
if (includeScenario) await mkdir(uploadDirectory)
const loginom = includeScenario
  ? await loginomConnectionFixture({ uploadDirectory, version: includeScenario === "scenario-without-version" ? null : undefined })
  : undefined
const resources = loginom?.resources ?? join(root, "resources")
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
let requests = 0
const hub = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/fixture/scenario-copy" && request.method === "GET") {
      const file = loginom?.packageFile(`/first-user/${scenario.name}`)
      return file ? new Response(await readFile(file)) : new Response(null, { status: 404 })
    }
    if (path === "/fixture/lose-upload-reply" && request.method === "POST" && loginom) {
      loginom.disconnectNextMove()
      return new Response(null, { status: 204 })
    }
    if (path.startsWith("/bundle/")) {
      const file = bundles.get(path.slice("/bundle/".length))
      return file ? new Response(file) : new Response(null, { status: 404 })
    }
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
  if (url.origin === hub.url.origin || (loginom && url.origin === new URL(loginom.url).origin)) return networkFetch(input, init)
  return Promise.reject(new Error("Unexpected request outside the Hub fixture"))
}, networkFetch)

try {
  if (loginom) {
    process.env.LOGINOM_AI_AGENT_HEADLESS = "1"
    await buildNodeHost(join(resources, "host"))
    await ServiceHost.start({ data: join(root, "data"), resources, network: "online" })
    const request = ServiceHost.connectionSettings.request
    await request("connection.verify-resources", {}, 60_000)
    const { validationId } = Schema.decodeUnknownSync(Loginom.Validation)(await request("connection.check", {
      revision: 0,
      url: loginom.url,
      username: "first-user",
      password: { operation: "replace", value: "fixture-password" },
    }, 60_000))
    await request("connection.save", { revision: 0, validationId }, 60_000)
  }
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const routes = yield* serveRoutes({
          app: { channel, version: "0.5.0" },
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
  try {
    if (loginom) await ServiceHost.close()
  } finally {
    await Promise.all([hub.stop(true), loginom?.close()])
  }
}

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import { request } from "node:http"
import { syncBuiltinESMExports } from "node:module"
import { once } from "node:events"
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import test from "node:test"
import { setTimeout } from "node:timers/promises"
import { buildDashboard } from "../../src/agent/build.ts"
import { treeHash } from "../../src/builder/build.ts"
import { draftDashboard, NO_SAMPLE, revokeDashboardDraft } from "../../src/agent/draft.ts"
import { prepareDashboard, readDashboardBinding, readDashboardSnapshot, removeDashboard, withDashboardStage } from "../../src/agent/folder.ts"
import { embeddedValues, preparePublish, finishPublish } from "../../src/agent/publish.ts"
import { dashboardServer } from "../../src/web/server.ts"

const resources = { template: resolve(import.meta.dirname, "../../template"), node: process.env.LOGINOM_AI_AGENT_TEST_NODE }
const confirmed = prepared => ({ timeoutMs: 0, expected: null, publish: async () => ({ status: "written", version: { name: "20261115T120000Z.json", sourceHash: prepared.publication.sourceHash } }) })

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "publish-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const builds = join(root, "builds")
  await mkdir(builds)
  const server = dashboardServer({ shell: new Uint8Array(), buildsRoot: builds, appOrigin: "http://dashboards.localhost:8101", mode: "normal", clientOrigins: [] })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server[Symbol.asyncDispose]())
  const origin = "http://127.0.0.1:" + server.address().port
  const binding = { packagePath: "/fixture/orders.lgp", workflowGuid: crypto.randomUUID(), nodeGuid: crypto.randomUUID() }
  const post = (route, data) => fetch(origin + "/dashboard/" + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  })
  async function refresh() {
    const response = await post("snapshots", {
      binding, nodeName: "Заказы", published: false, parameters: [{ name: "Budget", value: 100 }],
      sample: { schema: [{ name: "region", type: "string" }, { name: "total", type: "number" }], rows: [["Москва-Север", 123456], ["Юг", 7]] },
    })
    assert.equal(response.status, 201)
    const { id } = await response.json()
    return prepareDashboard({ readPublication: async () => null, id, origin, dashboards: join(root, "dashboards"), template: resources.template })
  }
  const work = (await refresh()).directory
  const operation = await mkdtemp(join(work, "../../.publish-"))
  return { work, resources, operation, builds, server, refresh, lookup: () => post("lookup", binding).then(response => response.json()) }
}

async function tree(dir) {
  const result = {}
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) result[join(entry.parentPath.slice(dir.length + 1), entry.name)] = await readFile(join(entry.parentPath, entry.name))
  }
  return result
}

test("prepare retains checked sources and serializes trusted metadata without sample", async t => {
  const input = await fixture(t)
  await writeFile(join(input.work, "src/main.tsx"), '\uFEFFdocument.body.textContent = "Привет 🟢"')
  const image = Buffer.from([0, 128, 255, 1])
  await writeFile(join(input.work, "src/logo.png"), image)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  const content = JSON.parse(prepared.publication.content)
  assert.deepEqual(content.binding, prepared.control.binding)
  assert.equal(content.title, "Заказы")
  assert.deepEqual(content.parameters, [{ name: "Budget", label: "Budget" }])
  assert.deepEqual(Buffer.from(content.files.find(file => file.path === "src/logo.png").content, "base64"), image)
  assert.equal(content.sample, undefined)
  assert.deepEqual(await tree(join(input.operation, "src")), await tree(join(input.work, "src")))
  assert.equal(content.files.find(file => file.path === "src/main.tsx").content, await readFile(join(input.work, "src/main.tsx"), "utf8"))
  assert.equal(prepared.publication.sourceHash, createHash("sha256").update(prepared.publication.content).digest("hex"))
})

test("publication checks sample values in every captured file including binary assets", async t => {
  const input = await fixture(t)
  const main = join(input.work, "src/main.tsx")
  await writeFile(main, 'document.body.textContent = "Москва-Север" + 123456 + "Юг"')
  const result = await preparePublish(input)
  assert.equal(result.ok, false)
  assert.match(result.text, /Москва-Север/)
  assert.match(result.text, /123456/)
  assert.doesNotMatch(result.text, /Юг/)
  assert.match(result.text, /публичн/)
  await writeFile(main, 'document.body.textContent = "Юг"')
  await writeFile(join(input.work, "src/logo.png"), Buffer.from("binary\0Москва-Север"))
  const binary = await preparePublish(input)
  assert.equal(binary.ok, false)
  assert.match(binary.text, /Москва-Север/)
  assert.doesNotMatch(binary.text, /123456/)
  await rm(join(input.work, "src/logo.png"))
  assert.equal((await preparePublish(input)).ok, true)
})

test("an accepted publication leaves a newer sample with identical rows intact", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  await input.refresh()
  const current = JSON.parse(await readFile(join(input.work, "../control/binding.json"), "utf8"))
  assert.notEqual(current.snapshotId, prepared.control.snapshotId)
  const name = "20261115T120000Z.json"
  const key = (await input.lookup()).key
  await writeFile(join(input.builds, "state.json"), JSON.stringify({ [`${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/${name}`]: {
    key, sourceHash: prepared.publication.sourceHash, status: "ready", buildHash: prepared.build.hash,
  } }))
  assert.equal((await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })).status, "published")
  const sample = JSON.parse(await readFile(join(input.work, "sample.json"), "utf8"))
  assert.deepEqual(sample.rows, [["Москва-Север", 123456], ["Юг", 7]])
})

test("edits to live src cannot conceal a sample value in the captured build", async t => {
  const input = await fixture(t)
  const source = join(input.work, "src")
  const main = join(source, "main.tsx")
  const clean = await readFile(main)
  // Simulate an editor changing src during the real recursive copy.
  const copy = fs.cp
  t.mock.method(fs, "cp", async (from, to, options) => {
    if (from !== source) return copy(from, to, options)
    await writeFile(main, 'document.body.textContent = "Москва-Север"')
    await copy(from, to, options)
    await writeFile(main, clean)
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const result = await preparePublish(input)
  assert.deepEqual(await readFile(main), clean)
  assert.equal(result.ok, false, result.text)
  assert.match(result.text, /Москва-Север/)
  assert.deepEqual(await readdir(input.builds), [])
})

test("approved sources survive concurrent draft installation and later pruning", async t => {
  const input = await fixture(t)
  const original = await readFile(join(input.work, "src/main.tsx"), "utf8")
  const unlink = fs.unlink
  const built = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let held = false
  t.mock.method(fs, "unlink", async path => {
    if (!held && basename(path) === "node_modules") {
      held = true
      built.resolve()
      await resume.promise
    }
    return unlink(path)
  })
  syncBuiltinESMExports()
  t.after(() => { resume.resolve(); t.mock.restoreAll(); syncBuiltinESMExports() })
  const pending = preparePublish(input)
  await built.promise
  const out = join(input.work, "../control/draft")
  await writeFile(join(input.work, "src/main.tsx"), 'document.body.textContent = "second"')
  const concurrent = await buildDashboard({ work: input.work, ...resources, out })
  resume.resolve()
  const prepared = await pending
  assert.equal(concurrent.ok, true, concurrent.output)
  assert.equal(prepared.ok, true, prepared.text)
  assert.equal(await treeHash(prepared.build.dir), prepared.build.hash)
  assert.deepEqual((await readdir(out)).sort(), [concurrent.hash, "current"].sort())
  assert.equal((await readFile(join(out, "current"), "utf8")).trim(), concurrent.hash)
  assert.equal(JSON.parse(prepared.publication.content).files.find(file => file.path === "src/main.tsx").content, original)
  for (const text of ["third", "fourth"]) {
    await writeFile(join(input.work, "src/main.tsx"), "document.body.textContent = " + JSON.stringify(text))
    const next = await buildDashboard({ work: input.work, ...resources, out })
    assert.equal(next.ok, true, next.output)
  }
  await assert.rejects(readdir(join(out, prepared.build.hash)), { code: "ENOENT" })
  let transferredContent
  const result = await finishPublish({ ...input, ...prepared, timeoutMs: 0, expected: null, publish: async request => {
    transferredContent = request.content
    assert.deepEqual(request.binding, prepared.control.binding)
    assert.equal(request.expected, null)
    return { status: "written", version: { name: "20261115T120000Z.json", sourceHash: prepared.publication.sourceHash } }
  } })
  assert.equal(transferredContent, prepared.publication.content)
  assert.equal(result.status, "pending")
  assert.ok(await readFile(join(input.work, "sample.json")))
})

test("an active publication build cleans up without modifying a reopened draft", { timeout: 15_000 }, async t => {
  const input = await fixture(t)
  const root = dirname(dirname(input.work))
  const captured = await readDashboardBinding(input.work, root)
  const copy = fs.cp
  const preparing = Promise.withResolvers()
  const resume = Promise.withResolvers()
  t.mock.method(fs, "cp", async (from, to, options) => {
    await copy(from, to, options)
    if (from === join(input.work, "src")) {
      preparing.resolve(dirname(to))
      await resume.promise
    }
  })
  syncBuiltinESMExports()
  t.after(() => { resume.resolve(); t.mock.restoreAll(); syncBuiltinESMExports() })

  const pending = withDashboardStage(input.work, operation => preparePublish({ ...input, operation }))
  const stage = await Promise.race([preparing.promise, pending.then(result => assert.fail(JSON.stringify(result)))])
  removeDashboard(input.work, root, captured)
  assert.ok((await stat(stage)).isDirectory())
  assert.equal((await input.refresh()).fresh, true)
  resume.resolve()
  assert.deepEqual(await pending, { ok: false, text: "Черновик изменился во время подготовки публикации." })
  await assert.rejects(stat(stage), { code: "ENOENT" })
  await assert.rejects(stat(join(input.work, "../control/draft")), { code: "ENOENT" })
})

test("missing sample stops preparation before building", async t => {
  const input = await fixture(t)
  await rm(join(input.work, "sample.json"))
  assert.deepEqual(await preparePublish(input), { ok: false, text: NO_SAMPLE })
  await assert.rejects(readdir(join(input.work, "../control/draft")), { code: "ENOENT" })
})

test("a type error returns compiler diagnostics and leaves the stand current alone", async t => {
  const input = await fixture(t)
  const { key } = await input.lookup()
  await mkdir(join(input.builds, key))
  const current = join(input.builds, key, "current")
  const previous = "f".repeat(64) + "\n"
  await writeFile(current, previous)
  await writeFile(join(input.work, "src/main.tsx"), 'const error: number = "text"; export {}')
  const result = await preparePublish(input)
  assert.equal(result.ok, false)
  assert.match(result.text, /^Сборка не удалась/)
  assert.match(result.text, /error TS/)
  assert.equal(await readFile(current, "utf8"), previous)
})

test("embedded-value diagnostics stay within the builder budget and explain public access", async t => {
  const input = await fixture(t)
  const text = "Ж".repeat(8192)
  const { sample } = readDashboardSnapshot(input.work)
  await writeFile(join(input.work, "sample.json"), JSON.stringify({ ...sample, rows: [[text, 7]] }))
  await writeFile(join(input.work, "src/main.tsx"), "document.body.textContent = " + JSON.stringify(text))
  const result = await preparePublish(input)
  assert.equal(result.ok, false)
  assert.match(result.text, /публичн/)
  assert.ok(Buffer.byteLength(result.text.split("\n").slice(1).join("\n")) <= 8192)
})

test("confirmed transfer survives loss of the local work folder", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  const name = "20261115T120000Z.json"
  const key = (await input.lookup()).key
  await writeFile(join(input.builds, "state.json"), JSON.stringify({ [`${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/${name}`]: {
    key, sourceHash: prepared.publication.sourceHash, status: "ready", buildHash: prepared.build.hash,
  } }))
  const result = await finishPublish({ ...input, ...prepared, timeoutMs: 1000, expected: null, publish: async () => {
    await rm(input.work, { recursive: true })
    return { status: "written", version: { name, sourceHash: prepared.publication.sourceHash } }
  } })
  assert.equal(result.status, "published")
  assert.match(result.text, /Не удалось сохранить основу локального черновика/)
  assert.match(result.text, /Не удалось удалить локальный образец/)
  assert.equal((await input.lookup()).currentVersion.name, name)
})

test("the embedded value threshold counts six Unicode code points", () => {
  const short = "🟢".repeat(3)
  const boundary = "🟢".repeat(6)
  assert.deepEqual(embeddedValues({ rows: [[short, boundary]] }, [Buffer.from(boundary)]), [boundary])
})

test("a locally valid source tree exceeding the JSON budget is refused before confirmation", async t => {
  const input = await fixture(t)
  await writeFile(join(input.work, "src/large.png"), Buffer.alloc(786432))
  const result = await preparePublish(input)
  assert.equal(result.ok, false)
  assert.match(result.text, /1 МБ/)
  assert.ok(await readFile(join(input.work, "sample.json")))
})

test("changed, cancelled and invalid host replies retain the draft without retry", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  const before = readDashboardSnapshot(input.work).control
  let writes = 0
  const request = { ...input, ...prepared, timeoutMs: 0, expected: null, publish: async () => {
    writes++
    return { status: "changed", latest: null }
  } }
  assert.equal((await finishPublish(request)).status, "needs-confirmation")
  assert.equal(writes, 1)
  await assert.rejects(finishPublish({ ...request, signal: AbortSignal.abort() }))
  assert.equal(writes, 1)
  for (const reply of [
    { status: "written", version: { name: "20261115T120000Z.json", sourceHash: "f".repeat(64) } },
    { status: "written", version: { name: "20261115T120000Z.json", sourceHash: prepared.publication.sourceHash }, extra: true },
  ]) await assert.rejects(finishPublish({ ...request, publish: async () => reply }), /DASHBOARD_WRITE_UNKNOWN/)
  await assert.rejects(finishPublish({ ...request, publish: async () => { writes++; throw Error("DASHBOARD_WRITE_UNKNOWN") } }), /DASHBOARD_WRITE_UNKNOWN/)
  assert.equal(writes, 2)
  assert.ok(await readFile(join(input.work, "sample.json")))
  assert.ok(await readFile(join(input.work, "src/main.tsx")))
  assert.deepEqual(readDashboardSnapshot(input.work).control, before)
})

test("finish confirms its own ready A even when B is current", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  const name = "20261115T120000Z.json"
  const key = (await input.lookup()).key
  const folder = `${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/`
  await writeFile(join(input.builds, "state.json"), JSON.stringify({
    [folder + name]: { key, sourceHash: prepared.publication.sourceHash, status: "ready", buildHash: prepared.build.hash },
    [folder + "20261115T120001Z.json"]: { key, sourceHash: "b".repeat(64), status: "ready", buildHash: "c".repeat(64) },
  }))
  const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
  assert.equal(result.status, "published")
  assert.equal(result.version.name, name)
  assert.match(result.text, /новая|новее/)
  await assert.rejects(readFile(join(input.work, "sample.json")), { code: "ENOENT" })
})

test("finish keeps polling after a text 503 and confirms its ready publication", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  const version = { name: "20261115T120000Z.json", sourceHash: prepared.publication.sourceHash }
  const { key } = await input.lookup()
  const folder = `${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/`
  await writeFile(join(input.builds, "state.json"), JSON.stringify({
    [folder + version.name]: { key, sourceHash: version.sourceHash, status: "ready", buildHash: prepared.build.hash },
  }))
  let lookups = 0
  const [handle] = input.server.listeners("request")
  input.server.removeListener("request", handle).on("request", (request, response) => {
    if (request.url === "/dashboard/lookup" && ++lookups === 1) {
      request.resume()
      response.writeHead(503, { "content-type": "text/plain" }).end("Temporary outage")
      return
    }
    handle(request, response)
  })
  let writes = 0
  const result = await finishPublish({ ...input, ...prepared, expected: null, timeoutMs: 10_000, publish: async () => {
    writes++
    return { status: "written", version }
  } })
  assert.equal(result.status, "published", result.text)
  assert.deepEqual(result.version, version)
  assert.equal(lookups, 2)
  assert.equal(writes, 1)
  await assert.rejects(readFile(join(input.work, "sample.json")), { code: "ENOENT" })
})

test("ready with a different source hash stays pending without a second write", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  const name = "20261115T120000Z.json"
  const key = (await input.lookup()).key
  const folder = `${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/`
  await writeFile(join(input.builds, "state.json"), JSON.stringify({ [folder + name]: { key, sourceHash: "b".repeat(64), status: "ready", buildHash: prepared.build.hash } }))
  let writes = 0
  const result = await finishPublish({ ...input, ...prepared, expected: null, timeoutMs: 50, publish: async () => {
    writes++
    return { status: "written", version: { name, sourceHash: prepared.publication.sourceHash } }
  } })
  assert.equal(result.status, "pending")
  assert.equal(writes, 1)
  assert.ok(await readFile(join(input.work, "sample.json")))
})

test("two own writes from A keep base C in either completion order and preserve a newer snapshot", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  const file = join(input.work, "../control/binding.json")
  const base = { name: "20261115T110000Z.json", sourceHash: "a".repeat(64) }
  const versions = ["20261115T120000Z.json", "20261115T130000Z.json"].map(name => ({ name, sourceHash: prepared.publication.sourceHash }))
  for (const order of [versions, [...versions].reverse()]) {
    await writeFile(file, JSON.stringify({ ...prepared.control, base }))
    await input.refresh()
    const refreshed = JSON.parse(await readFile(file, "utf8"))
    for (const version of order) await finishPublish({ ...input, ...prepared, control: { ...prepared.control, base }, expected: base, timeoutMs: 0, publish: async () => ({ status: "written", version }) })
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { ...refreshed, base: versions[1] })
    assert.ok(await readFile(join(input.work, "sample.json")))
  }
})

test("a ready publication survives sample cleanup failure with a warning", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  const sample = await readFile(join(input.work, "sample.json"))
  await rm(join(input.work, "sample.json"))
  await mkdir(join(input.work, "sample.json"))
  await writeFile(join(input.work, "sample.json/preserved"), sample)
  const name = "20261115T120000Z.json"
  const key = (await input.lookup()).key
  await writeFile(join(input.builds, "state.json"), JSON.stringify({ [`${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/${name}`]: {
    key, sourceHash: prepared.publication.sourceHash, status: "ready", buildHash: prepared.build.hash,
  } }))
  const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
  assert.equal(result.status, "published")
  assert.match(result.text, /Не удалось удалить локальный образец/)
  assert.deepEqual(await readFile(join(input.work, "sample.json/preserved")), sample)
  assert.equal((await input.lookup()).currentVersion.name, name)
})

test("ready after the two-minute deadline leaves the local sample without background cleanup", { timeout: 135_000 }, async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true)
  const sample = await readFile(join(input.work, "sample.json"))
  const source = await readFile(join(input.work, "src/main.tsx"))
  const name = "20261115T120000Z.json"
  const key = (await input.lookup()).key
  let writes = 0
  const start = Date.now()
  const result = await finishPublish({ ...input, ...prepared, expected: null, publish: async () => {
    writes++
    return { status: "written", version: { name, sourceHash: prepared.publication.sourceHash } }
  } })
  assert.equal(result.status, "pending")
  assert.ok(Date.now() - start >= 120_000)
  assert.equal(writes, 1)
  await writeFile(join(input.builds, "state.json"), JSON.stringify({ [`${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/${name}`]: {
    key, sourceHash: prepared.publication.sourceHash, status: "ready", buildHash: prepared.build.hash,
  } }))
  await setTimeout(3100)
  assert.equal((await input.lookup()).currentVersion.name, name)
  assert.deepEqual(await readFile(join(input.work, "sample.json")), sample)
  assert.deepEqual(await readFile(join(input.work, "src/main.tsx")), source)
  assert.equal(writes, 1)
})

async function startDraft(t, work, resources) {
  const root = dirname(work)
  const page = join(root, "draft.js")
  const selfcheck = join(root, "selfcheck.mjs")
  await writeFile(page, "fixture-draft-script")
  await writeFile(selfcheck, 'console.log(JSON.stringify({ ok: true, state: "ready", errors: [] }))')
  const output = await draftDashboard({ work, resources: { ...resources, page, selfcheck } })
  const url = output.match(/http:\/\/localhost:\d+\/[a-f0-9]{64}\//)?.[0]
  assert.ok(url, output)
  const response = await fetch(url + "data")
  assert.equal(response.status, 200)
  const body = await response.json()
  return { url, appUrl: body.appUrl, data: body }
}

async function markReady(input, prepared, name = "20261115T120000Z.json") {
  const key = (await input.lookup()).key
  await writeFile(join(input.builds, "state.json"), JSON.stringify({
    [`${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/${name}`]: {
      key, sourceHash: prepared.publication.sourceHash, status: "ready", buildHash: prepared.build.hash,
    },
  }))
}

function requestLoopback(url) {
  const parsed = new URL(url)
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: "127.0.0.1", port: Number(parsed.port), path: parsed.pathname + parsed.search, method: "GET", headers: { host: parsed.host } },
      response => {
        response.resume()
        response.on("end", () => resolve({ status: response.statusCode }))
      },
    )
    req.on("error", reject)
    req.end()
  })
}

test("published draft sample is revoked from loopback draft server", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  const draft = await startDraft(t, input.work, input.resources)
  assert.deepEqual(draft.data.sample.rows, [["Москва-Север", 123456], ["Юг", 7]])
  await markReady(input, prepared)
  const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
  assert.equal(result.status, "published")
  await assert.rejects(readFile(join(input.work, "sample.json")), { code: "ENOENT" })
  for (const endpoint of [draft.url + "data", draft.url, draft.url + "hash", draft.appUrl]) {
    const response = await requestLoopback(endpoint)
    assert.equal(response.status, 404, endpoint)
  }
})

test("publishing an older snapshot preserves a newer snapshot live draft", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  await input.refresh()
  const newer = await startDraft(t, input.work, input.resources)
  await markReady(input, prepared)
  const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
  assert.equal(result.status, "published")
  assert.ok(await readFile(join(input.work, "sample.json")))
  assert.equal((await fetch(newer.url + "data")).status, 200)
})

test("non-ready publication retains active loopback draft", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  const draft = await startDraft(t, input.work, input.resources)
  const pending = await finishPublish({ ...input, ...prepared, timeoutMs: 0, expected: null, publish: async () => ({
    status: "written", version: { name: "20261115T120000Z.json", sourceHash: prepared.publication.sourceHash },
  }) })
  assert.equal(pending.status, "pending")
  assert.equal((await fetch(draft.url + "data")).status, 200)

  const name = "20261115T120001Z.json"
  const key = (await input.lookup()).key
  await writeFile(join(input.builds, "state.json"), JSON.stringify({
    [`${prepared.control.binding.packagePath}.dashboards/${prepared.control.binding.nodeGuid}/${name}`]: {
      key, sourceHash: prepared.publication.sourceHash, status: "failed", error: "synthetic failure",
    },
  }))
  const failed = await finishPublish({ ...input, ...prepared, timeoutMs: 1000, expected: null, publish: async () => ({
    status: "written", version: { name, sourceHash: prepared.publication.sourceHash },
  }) })
  assert.equal(failed.status, "failed")
  assert.equal((await fetch(draft.url + "data")).status, 200)
})

test("published draft is revoked even when disk sample cleanup fails", async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  const draft = await startDraft(t, input.work, input.resources)
  await markReady(input, prepared)
  const result = await finishPublish({ ...input, ...prepared, timeoutMs: 1000, expected: null, publish: async () => {
    await rm(input.work, { recursive: true })
    return { status: "written", version: { name: "20261115T120000Z.json", sourceHash: prepared.publication.sourceHash } }
  } })
  assert.equal(result.status, "published")
  assert.equal((await fetch(draft.url + "data")).status, 404)
})

test("concurrent draft cannot re-register a revoked snapshot when sample.json remains on disk", { timeout: 30_000 }, async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  const draft = await startDraft(t, input.work, input.resources)
  const samplePath = join(input.work, "sample.json")
  const page = join(dirname(input.work), "draft.js")
  const selfcheck = join(dirname(input.work), "selfcheck.mjs")
  const originalUnlink = fsSync.unlinkSync
  const originalRm = fs.rm
  const built = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let failUnlink = true
  fsSync.unlinkSync = (path, ...rest) => {
    if (failUnlink && path === samplePath) throw Object.assign(Error("synthetic EACCES"), { code: "EACCES" })
    return originalUnlink(path, ...rest)
  }
  t.mock.method(fs, "rm", async (path, options) => {
    if (basename(path).startsWith(".stage-")) {
      built.resolve()
      await resume.promise
    }
    return originalRm(path, options)
  })
  syncBuiltinESMExports()
  t.after(() => {
    failUnlink = false
    resume.resolve()
    fsSync.unlinkSync = originalUnlink
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })

  const concurrent = draftDashboard({ work: input.work, resources: { ...input.resources, page, selfcheck } })
  await Promise.race([built.promise, concurrent.then(output => assert.fail(output))])
  await markReady(input, prepared)
  const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
  assert.equal(result.status, "published")
  assert.match(result.text, /Не удалось удалить локальный образец/)
  assert.ok(await readFile(samplePath))
  assert.equal((await requestLoopback(draft.url + "data")).status, 404)

  resume.resolve()
  const concurrentOutput = await concurrent
  assert.match(concurrentOutput, /^Черновик остановлен/)
  assert.doesNotMatch(concurrentOutput, /http:\/\/localhost/)
  assert.equal((await requestLoopback(draft.url + "data")).status, 404)

  const retryOutput = await draftDashboard({ work: input.work, resources: { ...input.resources, page, selfcheck } })
  assert.equal(retryOutput, NO_SAMPLE)
  assert.equal((await requestLoopback(draft.url + "data")).status, 404)

  failUnlink = false
  await input.refresh()
  const refreshed = await startDraft(t, input.work, input.resources)
  assert.equal((await requestLoopback(refreshed.url + "data")).status, 200)
})

test("revoking before draft server initialization still blocks registering that snapshot", { timeout: 30_000 }, async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  const page = join(dirname(input.work), "draft.js")
  const selfcheck = join(dirname(input.work), "selfcheck.mjs")
  await writeFile(page, "fixture-draft-script")
  await writeFile(selfcheck, 'console.log(JSON.stringify({ ok: true, state: "ready", errors: [] }))')
  const script = `
import { draftDashboard, NO_SAMPLE, revokeDashboardDraft } from ${JSON.stringify(new URL("../../src/agent/draft.ts", import.meta.url).href)};
await revokeDashboardDraft(${JSON.stringify(prepared.control.key)}, ${JSON.stringify(prepared.control.snapshotId)});
const output = await draftDashboard({
  work: ${JSON.stringify(input.work)},
  resources: ${JSON.stringify({ ...input.resources, page, selfcheck })},
});
if (output !== NO_SAMPLE) throw Error("unexpected draft output: " + output);
console.log("BLOCKED_OK");
`
  const child = spawn(process.env.LOGINOM_AI_AGENT_TEST_NODE ?? process.execPath, ["--input-type=module", "--eval", script], { stdio: ["ignore", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk })
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk })
  const [code] = await once(child, "close")
  assert.equal(code, 0, stderr)
  assert.equal(stdout.trim(), "BLOCKED_OK")
})

async function runNodeScript(script) {
  const child = spawn(process.env.LOGINOM_AI_AGENT_TEST_NODE ?? process.execPath, ["--input-type=module", "--eval", script], { stdio: ["ignore", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk })
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk })
  const [code] = await once(child, "close")
  return { code, stdout, stderr }
}

test("revoked snapshot stays blocked in fresh processes when sample.json remains on disk", { timeout: 30_000 }, async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  const draft = await startDraft(t, input.work, input.resources)
  const samplePath = join(input.work, "sample.json")
  const revokedPath = join(input.work, "../control/revoked", prepared.control.snapshotId.toLowerCase() + ".json")
  const page = join(dirname(input.work), "draft.js")
  const selfcheck = join(dirname(input.work), "selfcheck.mjs")
  const originalUnlink = fsSync.unlinkSync
  let failUnlink = true
  fsSync.unlinkSync = (path, ...rest) => {
    if (failUnlink && path === samplePath) throw Object.assign(Error("synthetic EACCES"), { code: "EACCES" })
    return originalUnlink(path, ...rest)
  }
  syncBuiltinESMExports()
  t.after(() => {
    failUnlink = false
    fsSync.unlinkSync = originalUnlink
    syncBuiltinESMExports()
  })

  await markReady(input, prepared)
  const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
  assert.equal(result.status, "published")
  assert.match(result.text, /Не удалось удалить локальный образец/)
  assert.ok(await readFile(samplePath))
  assert.deepEqual(JSON.parse(await readFile(revokedPath, "utf8")), { snapshotId: prepared.control.snapshotId })
  if (process.platform !== "win32") assert.equal((await stat(revokedPath)).mode & 0o777, 0o600)
  assert.equal((await requestLoopback(draft.url + "data")).status, 404)

  const draftUrl = new URL("../../src/agent/draft.ts", import.meta.url).href
  const folderUrl = new URL("../../src/agent/folder.ts", import.meta.url).href
  const publishUrl = new URL("../../src/agent/publish.ts", import.meta.url).href
  const blocked = await runNodeScript(`
import assert from "node:assert/strict";
import { draftDashboard, NO_SAMPLE } from ${JSON.stringify(draftUrl)};
import { readDashboardSnapshot } from ${JSON.stringify(folderUrl)};
import { preparePublish } from ${JSON.stringify(publishUrl)};
const work = ${JSON.stringify(input.work)};
const operation = ${JSON.stringify(input.operation)};
const resources = ${JSON.stringify({ ...input.resources, page, selfcheck })};
assert.equal(readDashboardSnapshot(work), undefined);
assert.equal(await draftDashboard({ work, resources }), NO_SAMPLE);
assert.deepEqual(await preparePublish({ work, operation, resources }), { ok: false, text: NO_SAMPLE });
console.log("CROSS_PROCESS_BLOCKED");
`)
  assert.equal(blocked.code, 0, blocked.stderr + blocked.stdout)
  assert.equal(blocked.stdout.trim(), "CROSS_PROCESS_BLOCKED")

  failUnlink = false
  await input.refresh()
  const refreshed = await runNodeScript(`
import assert from "node:assert/strict";
import { draftDashboard } from ${JSON.stringify(draftUrl)};
const output = await draftDashboard({
  work: ${JSON.stringify(input.work)},
  resources: ${JSON.stringify({ ...input.resources, page, selfcheck })},
});
const url = output.match(/http:\\/\\/localhost:\\d+\\/[a-f0-9]{64}\\//)?.[0];
assert.ok(url, output);
const response = await fetch(url + "data");
assert.equal(response.status, 200);
console.log("CROSS_PROCESS_REFRESHED");
`)
  assert.equal(refreshed.code, 0, refreshed.stderr + refreshed.stdout)
  assert.equal(refreshed.stdout.trim(), "CROSS_PROCESS_REFRESHED")
})

test("corrupt or non-file revocation marker fails closed until refresh", { timeout: 30_000 }, async t => {
  const input = await fixture(t)
  const prepared = await preparePublish(input)
  assert.equal(prepared.ok, true, prepared.text)
  t.after(() => revokeDashboardDraft(prepared.control.key))
  const page = join(dirname(input.work), "draft.js")
  const selfcheck = join(dirname(input.work), "selfcheck.mjs")
  await writeFile(page, "fixture-draft-script")
  await writeFile(selfcheck, 'console.log(JSON.stringify({ ok: true, state: "ready", errors: [] }))')
  const revokedDir = join(input.work, "../control/revoked")
  const revokedPath = join(revokedDir, prepared.control.snapshotId.toLowerCase() + ".json")
  for (const content of ["{", "{}", JSON.stringify({ snapshotId: "not-a-uuid" })]) {
    await rm(revokedDir, { recursive: true, force: true })
    await mkdir(revokedDir, { recursive: true })
    await writeFile(revokedPath, content)
    assert.equal(readDashboardSnapshot(input.work), undefined)
    assert.equal(await draftDashboard({ work: input.work, resources: { ...input.resources, page, selfcheck } }), NO_SAMPLE)
  }
  await rm(revokedDir, { recursive: true, force: true })
  await mkdir(revokedPath, { recursive: true })
  assert.equal(readDashboardSnapshot(input.work), undefined)
  assert.equal(await draftDashboard({ work: input.work, resources: { ...input.resources, page, selfcheck } }), NO_SAMPLE)
  // A non-directory control/revoked file fails closed until refresh replaces it.
  await rm(revokedDir, { recursive: true, force: true })
  await writeFile(revokedDir, "{")
  assert.equal(readDashboardSnapshot(input.work), undefined)
  assert.equal(await draftDashboard({ work: input.work, resources: { ...input.resources, page, selfcheck } }), NO_SAMPLE)

  await input.refresh()
  assert.ok(readDashboardSnapshot(input.work))
  const refreshed = await startDraft(t, input.work, input.resources)
  assert.equal((await requestLoopback(refreshed.url + "data")).status, 200)
})

test("publication fails closed when persisting revocation fails", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
  timeout: 30_000,
}, async t => {
  const draftUrl = new URL("../../src/agent/draft.ts", import.meta.url).href
  const folderUrl = new URL("../../src/agent/folder.ts", import.meta.url).href

  await t.test("unwritable control still removes sample.json", async t => {
    const input = await fixture(t)
    const prepared = await preparePublish(input)
    assert.equal(prepared.ok, true, prepared.text)
    t.after(() => revokeDashboardDraft(prepared.control.key))
    const controlDir = join(input.work, "../control")
    t.after(() => chmod(controlDir, 0o700).catch(() => undefined))
    await markReady(input, prepared)
    await chmod(controlDir, 0o500)
    try {
      const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
      assert.equal(result.status, "published")
      await assert.rejects(readFile(join(input.work, "sample.json")), { code: "ENOENT" })
    } finally {
      await chmod(controlDir, 0o700)
    }
  })

  await t.test("unwritable control and failed sample unlink fall back to sqlite across processes", async t => {
    const input = await fixture(t)
    const prepared = await preparePublish(input)
    assert.equal(prepared.ok, true, prepared.text)
    t.after(() => revokeDashboardDraft(prepared.control.key))
    const draft = await startDraft(t, input.work, input.resources)
    const samplePath = join(input.work, "sample.json")
    const controlDir = join(input.work, "../control")
    const page = join(dirname(input.work), "draft.js")
    const selfcheck = join(dirname(input.work), "selfcheck.mjs")
    const originalUnlink = fsSync.unlinkSync
    let failUnlink = true
    fsSync.unlinkSync = (path, ...rest) => {
      if (failUnlink && path === samplePath) throw Object.assign(Error("synthetic EACCES"), { code: "EACCES" })
      return originalUnlink(path, ...rest)
    }
    syncBuiltinESMExports()
    t.after(() => {
      failUnlink = false
      fsSync.unlinkSync = originalUnlink
      syncBuiltinESMExports()
      return chmod(controlDir, 0o700).catch(() => undefined)
    })

    await markReady(input, prepared)
    await chmod(controlDir, 0o500)
    try {
      const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
      assert.equal(result.status, "published")
      assert.match(result.text, /Не удалось удалить локальный образец/)
      assert.ok(await readFile(samplePath))
      assert.equal((await requestLoopback(draft.url + "data")).status, 404)

      const blocked = await runNodeScript(`
import assert from "node:assert/strict";
import { draftDashboard, NO_SAMPLE } from ${JSON.stringify(draftUrl)};
import { readDashboardSnapshot } from ${JSON.stringify(folderUrl)};
assert.equal(readDashboardSnapshot(${JSON.stringify(input.work)}), undefined);
assert.equal(await draftDashboard({
  work: ${JSON.stringify(input.work)},
  resources: ${JSON.stringify({ ...input.resources, page, selfcheck })},
}), NO_SAMPLE);
console.log("SQLITE_FALLBACK_BLOCKED");
`)
      assert.equal(blocked.code, 0, blocked.stderr + blocked.stdout)
      assert.equal(blocked.stdout.trim(), "SQLITE_FALLBACK_BLOCKED")
    } finally {
      await chmod(controlDir, 0o700)
    }

    failUnlink = false
    await input.refresh()
    const refreshed = await runNodeScript(`
import assert from "node:assert/strict";
import { draftDashboard } from ${JSON.stringify(draftUrl)};
const output = await draftDashboard({
  work: ${JSON.stringify(input.work)},
  resources: ${JSON.stringify({ ...input.resources, page, selfcheck })},
});
const url = output.match(/http:\\/\\/localhost:\\d+\\/[a-f0-9]{64}\\//)?.[0];
assert.ok(url, output);
const response = await fetch(url + "data");
assert.equal(response.status, 200);
console.log("SQLITE_FALLBACK_REFRESHED");
`)
    assert.equal(refreshed.code, 0, refreshed.stderr + refreshed.stdout)
    assert.equal(refreshed.stdout.trim(), "SQLITE_FALLBACK_REFRESHED")
  })

  await t.test("total persistence and cleanup failure returns failed and revokes in-process draft", async t => {
    const input = await fixture(t)
    const prepared = await preparePublish(input)
    assert.equal(prepared.ok, true, prepared.text)
    t.after(() => revokeDashboardDraft(prepared.control.key))
    const draft = await startDraft(t, input.work, input.resources)
    const folder = dirname(input.work)
    const dashboardsDir = dirname(folder)
    const controlDir = join(folder, "control")
    const lockDb = join(dashboardsDir, "." + basename(folder) + ".snapshot.sqlite")
    const page = join(folder, "draft.js")
    const selfcheck = join(folder, "selfcheck.mjs")
    const restore = async () => {
      await chmod(dashboardsDir, 0o700).catch(() => undefined)
      await chmod(lockDb, 0o600).catch(() => undefined)
      await chmod(controlDir, 0o700).catch(() => undefined)
      await chmod(input.work, 0o700).catch(() => undefined)
    }
    t.after(restore)
    await markReady(input, prepared)
    await chmod(controlDir, 0o500)
    await chmod(input.work, 0o500)
    await chmod(lockDb, 0o400)
    await chmod(dashboardsDir, 0o500)
    try {
      const result = await finishPublish({ ...input, ...prepared, ...confirmed(prepared), timeoutMs: 1000 })
      assert.equal(result.status, "failed")
      assert.match(result.text, /не удалось удалить локальный образец/i)
      assert.equal((await requestLoopback(draft.url + "data")).status, 404)
      assert.equal(await draftDashboard({ work: input.work, resources: { ...input.resources, page, selfcheck } }), NO_SAMPLE)
    } finally {
      await restore()
    }
  })
})

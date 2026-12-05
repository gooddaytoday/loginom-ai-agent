import { expect, test } from "bun:test"
import { once } from "node:events"
import { createServer } from "node:http"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readOnlineCatalog, readOnlineScenario, readOnlineSkill, type OnlineSkill } from "../src/hub-catalog"
import { hubSkillState } from "../src/hub-skill-state"
import { hubSkillsProfile } from "../src/hub-skills"
import { scenario, testCatalog } from "./fixture/hub"

async function fixture(scenarioBytes?: Uint8Array) {
  const directory = await mkdtemp(join(tmpdir(), "loginom-hub-"))
  const trustedRoot = join(directory, "root.json")
  const profile = join(directory, "profile")
  const build = testCatalog(join(directory, "versions.sqlite"), scenarioBytes)
  const first = await build(1)
  await writeFile(trustedRoot, first.root)
  let files = first.files
  let requests = 0
  let unavailable: string | undefined
  let truncate: string | undefined
  const server = createServer((request, response) => {
    requests++
    const path = request.url?.slice(1) ?? ""
    const bytes = files.get(path)
    if (path === unavailable || !bytes) {
      response.writeHead(path === unavailable ? 503 : 404).end()
      return
    }
    if (path === truncate) {
      const headers = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${bytes.length}\r\nConnection: close\r\n\r\n`)
      request.socket.end(Buffer.concat([headers, bytes.subarray(0, 8)]))
      return
    }
    response.end(bytes)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Expected a loopback Hub address")
  const baseURL = new URL(`http://127.0.0.1:${address.port}/`)
  return {
    build,
    baseURL,
    independentRelease: () => testCatalog(join(directory, "independent.sqlite"))(1),
    profile,
    trustedRoot,
    installRoot: (root: Uint8Array) => writeFile(trustedRoot, root),
    interruptAt(path?: string) {
      unavailable = path
    },
    truncateAt(path?: string) {
      truncate = path
    },
    file(path: string, bytes: Uint8Array) {
      files.set(path, bytes)
    },
    publish(next: typeof first) {
      files = next.files
    },
    requests: () => requests,
    list: (overrides?: { online?: boolean; trustedRoot?: string }) =>
      readOnlineCatalog({
        baseURL,
        profile,
        online: true,
        trustedRoot,
        signal: AbortSignal.timeout(10_000),
        ...overrides,
      }),
    preview: (selection: Parameters<typeof readOnlineSkill>[1] = { tier: "community", id: "clean-data", version: "1.2.0" }) => readOnlineSkill(
      { baseURL, profile, online: true, trustedRoot, signal: AbortSignal.timeout(10_000) },
      selection,
      () => true,
      (skill) => skill,
    ),
    async [Symbol.asyncDispose]() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(directory, { recursive: true, force: true })
    },
  }
}

test("a Loginom-signed scenario supplies its README and preserves the exact binary package", async () => {
  const bytes = Uint8Array.of(0x50, 0x4b, 0, 0xff)
  await using hub = await fixture(bytes)
  const preview = () => readOnlineScenario(
    { baseURL: hub.baseURL, profile: hub.profile, online: true, trustedRoot: hub.trustedRoot,
      signal: AbortSignal.timeout(10_000) },
    { id: scenario.id, version: scenario.version },
    (value) => value,
  )
  expect(await preview()).toMatchObject({ readme: scenario.readme, name: scenario.name, bytes })
  const next = await hub.build(2)
  const archive = [...next.files.keys()].find((path) => path.startsWith(`targets/loginom/${scenario.id}/`))
  if (!archive) throw new Error("Missing test scenario archive")
  hub.publish(next)
  hub.file(archive, Buffer.from("damaged"))
  expect(await preview()).toBeUndefined()
})

test("a scenario requiring a newer agent cannot be copied to Loginom", async () => {
  const bytes = Uint8Array.of(0x50, 0x4b, 0, 0xff)
  await using hub = await fixture(bytes)
  let uploads = 0
  const { handlers } = await hubSkillsProfile()(
    { baseURL: hub.baseURL, profile: hub.profile, trustedRoot: hub.trustedRoot, agentVersion: "0.4.0" },
    async () => new AbortController().signal,
    () => true,
    async ({ name }) => {
      uploads++
      return { kind: "package", name, path: `/user/${name}`, modifiedAt: "", sizeBytes: bytes.length }
    },
  )
  const call = {
    signal: AbortSignal.timeout(10_000),
    error(...[type, message, data]: [string, string, ...unknown[]]): never {
      throw Object.assign(new Error(message), { type, data })
    },
  }
  const preview = await handlers.previewScenario({ id: scenario.id, version: scenario.version, generation: 1 }, call)
  if (!("ticket" in preview)) throw new Error("Missing scenario preview ticket")
  expect(preview.card.requires.agent).toBe(">=0.5.0")
  const outcome = await handlers.openScenario({ ticket: preview.ticket, folder: "/user" }, call)
    .catch((error: unknown) => error)
  expect({ outcome, uploads }).toMatchObject({ outcome: { type: "incompatible", data: "agent" }, uploads: 0 })
})

test("signed metadata supplies the original cards and the reviewing role", async () => {
  await using hub = await fixture()
  const result = await hub.list()
  expect(result).toMatchObject({
    status: "ready",
    cards: [
      { tier: "loginom", id: "describe-metrics", kind: "skill" },
      {
        tier: "verified",
        id: "check-sales",
        kind: "action",
        version: "1.2.0",
        publisher: "Мария Соколова",
        review: { date: "2026-11-18", reviewer: "М. Орлова" },
      },
      { tier: "verified", id: "review-columns", kind: "skill" },
      { tier: "community", id: "clean-data", kind: "skill" },
    ],
  })
  expect(await hub.list()).toEqual(result)
})

test("metadata altered in transit clears the entire online catalog", async () => {
  await using hub = await fixture()
  const newer = await hub.build(2)
  hub.publish(newer)
  hub.file("metadata/2.verified.json", Buffer.from("damaged"))
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("a community signature cannot authorize the verified role, even in a signed snapshot", async () => {
  await using hub = await fixture()
  hub.publish(await hub.build(2, { foreignVerifiedKey: true }))
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("a catalog signed under a different root cannot take over an empty profile", async () => {
  await using hub = await fixture()
  hub.publish(await hub.independentRelease())
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("the persisted profile rejects a rollback after the first refresh completed", async () => {
  await using hub = await fixture()
  const old = await hub.build(1)
  hub.publish(await hub.build(2))
  expect((await hub.list()).status).toBe("ready")
  hub.publish(old)
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("replacing the installed root makes an existing profile reject the former repository", async () => {
  await using hub = await fixture()
  expect((await hub.list()).status).toBe("ready")

  const replacement = await hub.independentRelease()
  await hub.installRoot(replacement.root)
  expect(await hub.list()).toEqual({ status: "invalid" })

  hub.publish(replacement)
  expect((await hub.list()).status).toBe("ready")
})

test("the legacy profile cache retains rollback protection when migrated", async () => {
  await using hub = await fixture()
  const current = await hub.build(2)
  await mkdir(hub.profile)
  const files = Object.fromEntries(
    [...current.files].flatMap(([key, bytes]) => {
      if (!key.startsWith("metadata/")) return []
      return [[key.slice("metadata/".length).replace(/^\d+\./u, ""), Buffer.from(bytes).toString()]]
    }),
  )
  await writeFile(join(hub.profile, "online.json"), JSON.stringify(files))

  expect(await hub.list()).toEqual({ status: "invalid" })
  hub.publish(current)
  expect((await hub.list()).status).toBe("ready")
})

test("normal root rotation preserves rollback protection through a packaged root update", async () => {
  await using hub = await fixture()
  const old = await hub.build(1)
  hub.publish(await hub.build(2))
  expect((await hub.list()).status).toBe("ready")

  const rotated = await hub.build.rotateRoot(2)
  hub.publish(rotated)
  expect((await hub.list()).status).toBe("ready")
  await hub.installRoot(rotated.root)

  hub.publish(old)
  expect(await hub.list()).toEqual({ status: "invalid" })
  hub.publish(rotated)
  expect((await hub.list()).status).toBe("ready")
})

test("rotating online signing keys recovers from older version floors established by the previous keys", async () => {
  await using hub = await fixture()
  hub.publish(await hub.build(50))
  expect((await hub.list()).status).toBe("ready")

  hub.publish(await hub.build.rotateRoot(1, true))
  expect((await hub.list()).status).toBe("ready")

  hub.publish(await hub.build(51))
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("an accepted timestamp prevents rollback even when loading its snapshot was interrupted", async () => {
  await using hub = await fixture()
  const old = await hub.build(1)
  const next = await hub.build(2)
  hub.publish(old)
  expect((await hub.list()).status).toBe("ready")

  hub.publish(next)
  hub.interruptAt("metadata/2.snapshot.json")
  expect(await hub.list()).toEqual({ status: "unavailable" })
  hub.interruptAt()

  hub.publish(old)
  expect(await hub.list()).toEqual({ status: "invalid" })
  hub.publish(next)
  expect((await hub.list()).status).toBe("ready")
})

test("a response cut short after its headers is unavailable and retains rollback protection", async () => {
  await using hub = await fixture()
  const old = await hub.build(1)
  const next = await hub.build(2)
  expect((await hub.list()).status).toBe("ready")

  hub.publish(next)
  hub.truncateAt("metadata/2.snapshot.json")
  const partial = await fetch(new URL("metadata/2.snapshot.json", hub.baseURL))
  expect(partial.status).toBe(200)
  await expect(partial.arrayBuffer()).rejects.toThrow()
  expect(await hub.list()).toEqual({ status: "unavailable" })
  hub.truncateAt()

  hub.publish(old)
  expect(await hub.list()).toEqual({ status: "invalid" })
  hub.publish(next)
  expect((await hub.list()).status).toBe("ready")
})

test("opening the catalog removes only abandoned refresh directories", async () => {
  await using hub = await fixture()
  await mkdir(join(hub.profile, "refresh-a1b2c3"), { recursive: true })
  await mkdir(join(hub.profile, "refresh-not-tuf"))

  expect((await hub.list()).status).toBe("ready")
  expect(await readdir(hub.profile)).toContain("refresh-not-tuf")
  expect(await readdir(hub.profile)).not.toContain("refresh-a1b2c3")
})

test("expired metadata cannot show cards on a fresh profile", async () => {
  await using hub = await fixture()
  hub.publish(await hub.build(2, { now: new Date(Date.now() - 2 * 86_400_000) }))
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("signed revocations remove the affected version, and unsigned edits cannot restore it", async () => {
  await using hub = await fixture()
  const next = await hub.build(2, {
    revoked: [{ tier: "community", id: "clean-data", versions: ["1.2.0"], reason: "Withdrawn", date: "2026-11-18" }],
  })
  hub.publish(next)
  const result = await hub.list()
  if (result.status !== "ready") throw new Error(result.status)
  expect(result.cards.map(({ id }) => id)).toEqual(["describe-metrics", "check-sales", "review-columns"])

  for (const path of next.files.keys()) {
    if (path.endsWith(".revoked.json")) hub.file(path, Buffer.from("[]"))
  }
  expect(await hub.list()).toEqual({ status: "invalid" })
})

test("device mode and a missing installed trust anchor make no requests", async () => {
  await using hub = await fixture()
  expect(await hub.list({ online: false })).toEqual({ status: "disabled" })
  expect(await hub.list({ trustedRoot: join(tmpdir(), "absent-loginom-hub-root.json") })).toEqual({
    status: "unconfigured",
  })
  expect(hub.requests()).toBe(0)
})

test("the verified archive supplies the original text and rejects archive bytes changed in transit", async () => {
  await using hub = await fixture()
  const result = await hub.preview()
  expect(result?.files).toEqual([
    {
      path: "SKILL.md",
      text: "# Проверка качества\nПроверьте пропуски и дубликаты\u200b.\n<!-- HUB_REVIEW_COMMENT -->\nСм. references/checklist.txt.\n",
    },
    { path: "references/checklist.txt", text: "HUB_REFERENCE_ORIGINAL\nСначала посчитайте пропуски.\n" },
  ])

  const newer = await hub.build(2)
  hub.publish(newer)
  const archive = [...newer.files.keys()].find((path) => path.startsWith("targets/community/clean-data/"))
  if (!archive) throw new Error("Missing test skill archive")
  hub.file(archive, Buffer.from("damaged"))
  expect(await hub.preview()).toBeUndefined()
})

test("an interrupted change preserves the legacy installation and restoration rejects altered saved bytes", async () => {
  await using hub = await fixture()
  const original = await hub.preview()
  if (!original) throw new Error("Missing signed skill")
  const selection = { tier: original.card.tier, id: original.card.id, version: original.card.version, revision: "legacy" }
  const legacy = join(hub.profile, "installed", "community.clean-data.json")
  await mkdir(join(hub.profile, "installed"))
  const record = {
    format: 1,
    tier: original.card.tier,
    size: original.card.size,
    item: original.item,
    accepted: true,
    files: original.files,
  }
  await writeFile(legacy, JSON.stringify(record))
  const state = hubSkillState(hub.profile)
  const journal = state.read(selection.id)
  const { active } = journal
  if (!active) throw new Error("Missing legacy installation")
  const stopped = new AbortController()
  stopped.abort()
  await expect(state.commit(selection.id, journal, { kind: "remove", before: active }, stopped.signal)).rejects.toThrow()

  const bind = () => hubSkillsProfile()(
    { ...hub, agentVersion: "0.5.0" },
    async () => new AbortController().signal,
    () => true,
    () => { throw new Error("Unexpected scenario upload") },
  )
  const context = {
    signal: AbortSignal.timeout(10_000),
    error(...args: unknown[]): never {
      throw new Error(String(args[0]))
    },
  }
  const { handlers } = await bind()
  expect(await handlers.installed({}, context)).toMatchObject({
    skills: [{ skillID: "community.clean-data", revision: "legacy", status: "ready" }],
  })
  expect(await handlers.history({}, context)).toEqual({ events: [] })
  expect(await handlers.remove(selection, context)).toEqual({})
  const removed = await (await bind()).handlers.history({}, context)
  expect(removed.events).toMatchObject([{ kind: "remove", canRevert: true }])
  const event = removed.events[0]
  if (!event) throw new Error("Missing removal")
  await writeFile(legacy, JSON.stringify({ ...record, files: [{ path: "SKILL.md", text: "Modified on disk" }] }))
  expect((await (await bind()).handlers.history({}, context)).events).toMatchObject([{ kind: "remove", canRevert: false }])
  await expect((await bind()).handlers.revert({ id: selection.id, event: event.id }, context)).rejects.toThrow("invalid")
  expect(await handlers.installed({}, context)).toEqual({ skills: [], damaged: false })
})

function rpcCall() {
  return {
    signal: AbortSignal.timeout(10_000),
    error(...args: unknown[]): never {
      throw new Error(String(args[0]))
    },
  }
}

function legacyRecord({ card, item, files }: OnlineSkill) {
  return JSON.stringify({ format: 1, tier: card.tier, size: card.size, item, accepted: card.tier === "community", files })
}

test.each(["changed files", "truncated record"] as const)("E2 promotion repair restores the community link after %s", async (damage) => {
  await using hub = await fixture()
  const community = hub.build.entries.find(({ item }) => item.id === "clean-data")
  const reviewed = hub.build.entries.find(({ item }) => item.id === "review-columns")
  const previous = await hub.preview()
  if (!previous || !community || !reviewed || !("review" in reviewed.item)) throw new Error("Missing test releases")
  const original = { id: "clean-data", version: "1.2.0" }
  await mkdir(join(hub.profile, "installed"))
  const oldPath = join(hub.profile, "installed", "community.clean-data.json")
  await writeFile(oldPath, legacyRecord(previous))
  hub.publish(await hub.build(2, {
    entries: [...hub.build.entries.filter(({ item }) => item.id !== original.id), {
      ...community, tier: "verified", item: { ...community.item, review: reviewed.item.review },
    }],
    revoked: [{ tier: "community", id: original.id, versions: [original.version], reason: "Promoted", date: "2026-11-18" }],
  }))
  const selection = { ...original, tier: "verified", revision: "legacy" } as const
  const promoted = await hub.preview(selection)
  if (!promoted) throw new Error("Missing signed promotion")
  const verifiedPath = join(hub.profile, "installed", "verified.clean-data.json")
  const damaged = damage === "truncated record"
    ? legacyRecord(promoted).slice(0, 40)
    : legacyRecord({ ...promoted, files: [{ path: "SKILL.md", text: "Modified on disk" }] })
  await writeFile(verifiedPath, damaged)

  const bind = () => hubSkillsProfile()(
    { ...hub, agentVersion: "0.5.0" },
    async () => new AbortController().signal,
    () => true,
    () => { throw new Error("Unexpected scenario upload") },
  )
  expect(await (await bind()).canInvoke(["verified.clean-data"])).toBe(false)
  expect(await (await bind()).canInvoke(["community.clean-data"])).toBe(false)
  const service = await bind()
  expect(await service.handlers.history({}, rpcCall())).toEqual({ events: [] })
  if (damage === "truncated record")
    expect(await service.handlers.installed({}, rpcCall())).toEqual({ damaged: true, skills: [] })
  const repair = await service.handlers.preview(selection, rpcCall())
  if (!("ticket" in repair)) throw new Error("Missing signed repair preview")
  const installed = await service.handlers.install({ ticket: repair.ticket, accepted: false }, rpcCall())
  if (!("revision" in installed)) throw new Error("Repair did not install the verified skill")
  const before = await bind()
  expect(await before.handlers.installed({}, rpcCall())).toMatchObject({
    damaged: false, skills: [{ skillID: "verified.clean-data", status: "ready" }],
  })
  expect(await before.canInvoke(["verified.clean-data"])).toBe(true)
  expect(before.resolve("community.clean-data")).toBe("verified.clean-data")
  expect(await before.handlers.remove({ ...selection, revision: installed.revision }, rpcCall())).toEqual({})
  expect(await (await bind()).canInvoke(["community.clean-data"])).toBe(false)
  const removed = (await (await bind()).handlers.history({}, rpcCall())).events[0]
  if (!removed) throw new Error("Missing removal")
  expect(removed.canRevert).toBe(true)
  await rm(oldPath)
  expect(await (await bind()).handlers.revert({ id: original.id, event: removed.id }, rpcCall())).toEqual({})
  const restarted = await bind()
  expect(restarted.resolve("community.clean-data")).toBe("verified.clean-data")
  expect(await restarted.canInvoke(["verified.clean-data"])).toBe(true)
  expect((await restarted.handlers.history({}, rpcCall())).events.map(({ kind }) => kind)).toEqual(["revert", "remove", "install"])
})

test("undoing the first Hub install removes it across locations even when the catalog is unavailable", async () => {
  await using hub = await fixture()
  let online = true
  const profile = hubSkillsProfile()
  const bind = () => profile(
    { ...hub, agentVersion: "0.5.0" },
    async () => online ? new AbortController().signal : AbortSignal.abort(),
    () => true,
    () => { throw new Error("Unexpected scenario upload") },
  )
  const service = await bind()
  const other = await bind()
  const selection = { tier: "community", id: "clean-data", version: "1.2.0" } as const
  const preview = await service.handlers.preview(selection, rpcCall())
  if (!("ticket" in preview)) throw new Error("Missing signed preview")
  const installed = await service.handlers.install({ ticket: preview.ticket, accepted: true }, rpcCall())
  expect(installed).toMatchObject({ status: "ready" })
  online = false
  const before = hub.requests()
  const first = (await other.handlers.history({}, rpcCall())).events[0]
  expect(first).toMatchObject({ kind: "install", canRevert: true })
  if (!first) throw new Error("Missing install event")

  const revert = { id: selection.id, event: first.id }
  expect(await other.handlers.revert(revert, rpcCall())).toEqual({})
  expect(await service.handlers.revert(revert, rpcCall())).toEqual({})
  expect(await service.handlers.installed({}, rpcCall())).toEqual({ skills: [], damaged: false })
  expect(await other.canInvoke(["community.clean-data"])).toBe(false)
  expect((await other.handlers.history({}, rpcCall())).events.map(({ kind }) => kind)).toEqual(["revert", "install"])
  expect(hub.requests()).toBe(before)
})

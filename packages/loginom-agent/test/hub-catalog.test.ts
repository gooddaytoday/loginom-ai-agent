import { expect, test } from "bun:test"
import { once } from "node:events"
import { createServer } from "node:http"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readOnlineCatalog, readOnlineSkill } from "../src/hub-catalog"
import { hubSkillState } from "../src/hub-skill-state"
import { hubSkillsProfile } from "../src/hub-skills"
import { testCatalog } from "./fixture/hub"

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "loginom-hub-"))
  const trustedRoot = join(directory, "root.json")
  const profile = join(directory, "profile")
  const build = testCatalog(join(directory, "versions.sqlite"))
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
    trustedRoot,
    independentRelease: () => testCatalog(join(directory, "independent.sqlite"))(1),
    profile,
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
    preview: () => readOnlineSkill(
      { baseURL, profile, online: true, trustedRoot, signal: AbortSignal.timeout(10_000) },
      { tier: "community", id: "clean-data", version: "1.2.0" },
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
  const { active, events } = state.read(selection.id)
  if (!active) throw new Error("Missing legacy installation")
  const stopped = new AbortController()
  stopped.abort()
  await expect(state.commit(selection.id, events, { kind: "remove", before: active }, stopped.signal)).rejects.toThrow()

  const bind = () => hubSkillsProfile()({
    baseURL: hub.baseURL, profile: hub.profile, trustedRoot: hub.trustedRoot,
  }, async () => true, () => true).handlers
  const context = {
    signal: AbortSignal.timeout(10_000),
    error(...args: unknown[]): never {
      throw new Error(String(args[0]))
    },
  }
  const handlers = bind()
  expect(await handlers.installed({}, context)).toMatchObject({
    skills: [{ skillID: "community.clean-data", revision: "legacy", status: "ready" }],
  })
  expect(await handlers.history({}, context)).toEqual({ events: [] })
  expect(await handlers.remove(selection, context)).toEqual({})
  const removed = await bind().history({}, context)
  expect(removed.events).toMatchObject([{ kind: "remove", canRevert: true }])
  const event = removed.events[0]
  if (!event) throw new Error("Missing removal")
  await writeFile(legacy, JSON.stringify({ ...record, files: [{ path: "SKILL.md", text: "Modified on disk" }] }))
  expect((await bind().history({}, context)).events).toMatchObject([{ kind: "remove", canRevert: false }])
  await expect(bind().revert({ id: selection.id, event: event.id }, context)).rejects.toThrow("invalid")
  expect(await handlers.installed({}, context)).toEqual({ skills: [], damaged: false })
})

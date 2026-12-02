import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readOnlineCatalog } from "../src/hub-catalog"
import { testCatalog } from "./fixture/hub"

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "loginom-hub-"))
  const trustedRoot = join(directory, "root.json")
  const profile = join(directory, "profile")
  const build = testCatalog()
  const first = await build(1)
  await writeFile(trustedRoot, first.root)
  let files = first.files
  let requests = 0
  let unavailable: string | undefined
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests++
      const path = new URL(request.url).pathname.slice(1)
      if (path === unavailable) return new Response(null, { status: 503 })
      const bytes = files.get(path)
      return bytes ? new Response(Buffer.from(bytes)) : new Response(null, { status: 404 })
    },
  })
  return {
    build,
    profile,
    installRoot: (root: Uint8Array) => writeFile(trustedRoot, root),
    interruptAt(path?: string) {
      unavailable = path
    },
    file(path: string, bytes: Uint8Array) {
      files.set(path, bytes)
    },
    publish(next: typeof first) {
      files = next.files
    },
    requests: () => requests,
    list: (options?: { online?: boolean; trustedRoot?: string }) =>
      readOnlineCatalog({
        baseURL: server.url,
        profile,
        online: true,
        trustedRoot,
        signal: AbortSignal.timeout(10_000),
        ...options,
      }),
    async [Symbol.asyncDispose]() {
      await server.stop(true)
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
  hub.publish(await testCatalog()(1))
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

  const replacement = await testCatalog()(1)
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
  expect(result.cards.map(({ id }) => id)).toEqual(["describe-metrics", "check-sales"])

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

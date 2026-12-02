import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readOnlineCatalog, readOnlineSkill } from "../src/hub-catalog"
import { testCatalog } from "./fixture/hub"

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "loginom-hub-"))
  const trustedRoot = join(directory, "root.json")
  const build = testCatalog()
  const first = await build(1)
  await writeFile(trustedRoot, first.root)
  let files = first.files
  let requests = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests++
      const bytes = files.get(new URL(request.url).pathname.slice(1))
      return bytes ? new Response(Buffer.from(bytes)) : new Response(null, { status: 404 })
    },
  })
  const options = {
    baseURL: server.url,
    profile: join(directory, "profile"),
    online: true,
    trustedRoot,
  }
  return {
    build,
    file(path: string, bytes: Uint8Array) {
      files.set(path, bytes)
    },
    publish(next: typeof first) {
      files = next.files
    },
    requests: () => requests,
    list: (overrides?: { online?: boolean; trustedRoot?: string }) =>
      readOnlineCatalog({
        ...options,
        signal: AbortSignal.timeout(10_000),
        ...overrides,
      }),
    preview: () => readOnlineSkill(
      { ...options, signal: AbortSignal.timeout(10_000) },
      { tier: "community", id: "clean-data", version: "1.2.0" },
      () => true,
    ),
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

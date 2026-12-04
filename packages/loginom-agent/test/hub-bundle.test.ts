import { expect, setSystemTime, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hubSkillsProfile } from "../src/hub-skills"
import type { OwnSkillEditor } from "../src/own-skills"
import { inspectHubBundle, offlineCatalogInfo, withOfflineCatalog } from "../src/hub-bundle"
import { makeHubBundle, offlineCatalog } from "./fixture/hub-bundle"

test("verifies exactly the signed subset and keeps newer trust when accepting an older bundle", async () => {
  const profile = await mkdtemp(join(tmpdir(), "hub-bundle-"))
  try {
    const build = offlineCatalog(join(profile, "versions.sqlite"), 20)
    const old = await build(1)
    const fresh = await build(2, {
      revoked: [{ tier: "verified", id: "review-columns", versions: ["1.2.0"], reason: "Withdrawn", date: "2026-11-18" }],
    })
    const offlineRoot = join(profile, "anchor.json")
    await writeFile(offlineRoot, old.root)
    const source = { profile, offlineRoot }
    const signal = AbortSignal.timeout(10_000)
    const newerFile = await makeHubBundle(fresh.files, ["check-sales"])
    const first = await inspectHubBundle(source, newerFile, signal, (value) => value)
    expect(first.items.map(({ card }) => card.id)).toEqual(["check-sales"])
    expect(first.expires - Date.now()).toBeLessThan(30 * 86_400_000)
    expect(await offlineCatalogInfo(source)).toEqual({ expires: first.expires })

    const trusted = await readFile(join(profile, "offline.json"), "utf8")
    const oldFile = await makeHubBundle(old.files, ["describe-metrics", "review-columns", "clean-data"])
    const preview = await inspectHubBundle(source, oldFile, signal, (value) => value)
    expect(preview.older).toBe(true)
    expect(preview.items.map(({ card }) => card.id)).toEqual(["describe-metrics", "clean-data"])
    expect(preview.items.every(({ available }) => available)).toBe(true)
    expect(preview.items[1]?.skill?.files).toEqual([
      { path: "SKILL.md", text: "# Проверка качества\nПроверьте пропуски и дубликаты\u200b.\n<!-- HUB_REVIEW_COMMENT -->\nСм. references/checklist.txt.\n" },
      { path: "references/checklist.txt", text: "HUB_REFERENCE_ORIGINAL\nСначала посчитайте пропуски.\n" },
    ])
    expect(await readFile(join(profile, "offline.json"), "utf8")).toBe(trusted)
    expect(await withOfflineCatalog(source, signal, async ({ catalog }) => [...catalog.withdrawn])).toEqual([
      "verified/review-columns/1.2.0.zip",
    ])

    const bad = await makeHubBundle(old.files, ["describe-metrics"], (path, data) =>
      path.endsWith(".zip") ? Buffer.from("tampered") : data,
    )
    await expect(inspectHubBundle(source, bad, signal, () => undefined)).rejects.toThrow()
    expect(await readFile(join(profile, "offline.json"), "utf8")).toBe(trusted)

    const wrongRoot = await offlineCatalog(join(profile, "foreign.sqlite"))(1)
    const wrongFile = await makeHubBundle(wrongRoot.files, ["clean-data"])
    await expect(inspectHubBundle(source, wrongFile, signal, () => undefined)).rejects.toThrow()
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})

test("rejects archives with expired signed metadata", async () => {
  const profile = await mkdtemp(join(tmpdir(), "hub-bundle-"))
  try {
    const expired = await offlineCatalog(join(profile, "versions.sqlite"), -1)(1)
    const offlineRoot = join(profile, "anchor.json")
    await writeFile(offlineRoot, expired.root)
    const file = await makeHubBundle(expired.files, ["describe-metrics"])
    await expect(inspectHubBundle({ profile, offlineRoot }, file, AbortSignal.timeout(10_000), () => undefined))
      .rejects.toThrow(/expired/i)
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})

test("an installed skill loads into a new service profile after the bundle expires", async () => {
  const profile = await mkdtemp(join(tmpdir(), "hub-bundle-"))
  try {
    const signed = await offlineCatalog(join(profile, "versions.sqlite"), 1)(1)
    const offlineRoot = join(profile, "anchor.json")
    await writeFile(offlineRoot, signed.root)
    const archive = (await makeHubBundle(signed.files, ["clean-data"])).toString("base64")
    const source = { profile, offlineRoot, trustedRoot: undefined, baseURL: new URL("https://offline.invalid/"), agentVersion: "0.5.0" }
    const start = () => hubSkillsProfile()(source, async () => AbortSignal.abort(), () => true, () => {
      throw new Error("Offline skill installation must not upload a scenario")
    })
    const call = {
      signal: AbortSignal.timeout(10_000),
      error(...[type, message]: [string, string, ...unknown[]]): never {
        throw new Error(`${type}: ${message}`)
      },
    }
    const first = await start()
    const preview = await first.handlers.previewBundle({ archive }, call)
    if (!("ticket" in preview) || !preview.ticket) throw new Error("Missing preview ticket")
    await expect(first.handlers.installBundle({ ticket: preview.ticket, accepted: false }, call)).rejects.toThrow("consent:")
    const result = await first.handlers.installBundle({ ticket: preview.ticket, accepted: true }, call)
    expect(result).toMatchObject([{ skillID: "community.clean-data", status: "ready" }])

    setSystemTime(new Date(preview.expires + 1000))
    const restarted = await start()
    await expect(restarted.handlers.previewBundle({ archive }, call)).rejects.toThrow("expired:")
    expect(await restarted.canInvoke(["community.clean-data"])).toBe(true)
    const restored: { path: string; text: string }[] = []
    restarted.apply({
      alias() {},
      add(skill: Parameters<OwnSkillEditor["add"]>[0], files?: Readonly<Record<string, string>>) {
        restored.push({ path: "SKILL.md", text: skill.content })
        for (const [path, text] of Object.entries(files ?? {})) restored.push({ path, text })
      },
    })
    expect<readonly { path: string; text: string }[]>(restored).toEqual(preview.items[0]?.files ?? [])
  } finally {
    setSystemTime()
    await rm(profile, { recursive: true, force: true })
  }
})

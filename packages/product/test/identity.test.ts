import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Product, productChannel, productName, productSlug, skillInstallConfirmation } from "../src/index"
import { isReservedSkillName } from "../src/skills"
import release from "../loginom-release.json"

test("only a complete skill publication request requires one-time confirmation", () => {
  const lines = ["Install columns", "Source: columns"]
  const request = { permission: "skill_install", metadata: { operationId: "installation", skillInstall: lines } }
  expect(skillInstallConfirmation(request)).toEqual(lines)
  expect(skillInstallConfirmation({ permission: "skill_install" })).toBeUndefined()
  expect(skillInstallConfirmation({ ...request, permission: "read" })).toBeUndefined()
  for (const value of [undefined, [], ["Install columns", 1]]) {
    expect(skillInstallConfirmation({ ...request, metadata: { ...request.metadata, skillInstall: value } })).toBeUndefined()
  }
})

test("skill authoring and installation have reserved product names", () => {
  expect(isReservedSkillName("loginom-create-skill")).toBe(true)
  expect(isReservedSkillName("loginom-install-skill")).toBe(true)
  expect(isReservedSkillName("check-columns")).toBe(false)
})

test("first-run Loginom defaults use the public service address and no knowledge service is pinned", () => {
  expect(Product.connection.url).toBe("https://app.loginom.ai")
  expect("knowledgeEndpoint" in Product).toBe(false)
  expect(JSON.stringify(release)).not.toContain("mcp.loginom.ai")
})

test("release channels cannot share application storage identity", () => {
  const channels = ["prod", "beta", "dev"] as const
  expect(new Set(channels.map((channel) => Product.channels[channel])).size).toBe(3)
  expect(new Set(channels.map(productSlug)).size).toBe(3)
  expect(new Set(channels.map(productName)).size).toBe(3)
  expect(productChannel("upstream")).toBe("dev")
  expect(productChannel(undefined)).toBe("dev")
})

test("identity cannot be changed after startup and has no update fallback", () => {
  expect(Object.isFrozen(Product)).toBe(true)
  expect(
    Object.values(Product)
      .filter((value) => value && typeof value === "object")
      .every(Object.isFrozen),
  ).toBe(true)
  expect(() => Object.assign(Product.channels, { prod: "upstream" })).toThrow()
  expect(Product.updateFeed).toBeNull()
  expect(Product.wordmark).toBe("Loginom AI")
})

test("the bundle bakes the feed parameter and defaults to disabled", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-feed-bundle-"))
  try {
    const cases = [null, "", "https://example.test/updates/"].map((value, index) => ({
      value,
      file: join(root, `${index}.mjs`),
    }))
    // Populate the whole directory before Bun's resolver sees the first import.
    for (const { value, file } of cases) {
      const bundle = await Bun.build({
        entrypoints: [new URL("../src/index.ts", import.meta.url).pathname],
        target: "bun",
        define: { LOGINOM_AI_AGENT_UPDATE_FEED: JSON.stringify(value) },
      })
      expect(bundle.success).toBe(true)
      await writeFile(file, await bundle.outputs[0].text())
    }
    for (const { value, file } of cases) {
      const built = await import(pathToFileURL(file).href)
      expect(built.Product.updateFeed).toBe(value || null)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("the bundle bakes immutable GitHub endpoints and runtime environment cannot replace them", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-github-bundle-"))
  try {
    const api = "https://api.example.test/repos/owner/repo/releases/"
    const download = "https://github.example.test/owner/repo/releases/download/"
    const bundle = await Bun.build({
      entrypoints: [new URL("../src/index.ts", import.meta.url).pathname],
      target: "bun",
      define: {
        LOGINOM_AI_AGENT_UPDATE_FEED: "null",
        LOGINOM_AI_AGENT_UPDATE_GITHUB_API: JSON.stringify(api),
        LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD: JSON.stringify(download),
      },
    })
    expect(bundle.success).toBe(true)
    const file = join(root, "github.mjs")
    await writeFile(file, await bundle.outputs[0].text())
    const built = await import(pathToFileURL(file).href)
    expect(built.Product.updateGithub).toEqual({ api, download })
    expect(Object.isFrozen(built.Product.updateGithub)).toBe(true)
    expect(Product.updateGithub).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

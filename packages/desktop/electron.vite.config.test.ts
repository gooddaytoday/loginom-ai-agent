import { expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { existsSync } from "node:fs"
import path from "node:path"
import { MainConfigFactory } from "electron-vite"
import { build } from "vite"
import createConfig from "./electron.vite.config"
import pkg from "./package.json"

const load = async (command: "build" | "serve") => ({
  config: await createConfig({ command, mode: command === "build" ? "production" : "development" }),
})

// Bundled into the main process, so the manifest must not also ship them as external packages.
const bundled = ["effect", "@effect/platform-node", "@effect/platform-node-shared", "drizzle-orm"]

test("minifies only builds, previews onboarding only in development, and ships sourcemaps and public assets", async () => {
  const previous = process.env.LOGINOM_AI_AGENT_TEST_ONBOARDING

  try {
    process.env.LOGINOM_AI_AGENT_TEST_ONBOARDING = "1"

    for (const command of ["build", "serve"] as const) {
      const result = await load(command)

      for (const target of [result.config.main, result.config.preload, result.config.renderer])
        expect(target?.build?.minify).toBe(command === "build")
      expect(result.config.renderer?.define?.["import.meta.env.LOGINOM_AI_AGENT_TEST_ONBOARDING"]).toBe(
        JSON.stringify(command === "serve"),
      )
    }

    delete process.env.LOGINOM_AI_AGENT_TEST_ONBOARDING
    const serve = await load("serve")
    expect(serve.config.renderer?.define?.["import.meta.env.LOGINOM_AI_AGENT_TEST_ONBOARDING"]).toBe("false")

    expect((await load("build")).config.main?.build?.externalizeDeps).toEqual({ exclude: bundled })
  } finally {
    delete process.env.LOGINOM_AI_AGENT_TEST_ONBOARDING

    if (previous !== undefined) process.env.LOGINOM_AI_AGENT_TEST_ONBOARDING = previous
  }

  const renderer = (await load("build")).config.renderer
  // Sentry uploads the renderer source maps, then deletes them.
  expect(renderer?.build?.sourcemap).toBe(true)

  // Vite resolves publicDir from the renderer root, not from the config file.
  const root = renderer?.root ?? ""
  const publicDir = renderer?.publicDir || ""
  expect(existsSync(path.resolve(import.meta.dirname, root, publicDir, "oc-theme-preload.js"))).toBe(true)
})

// Loginom AI Agent: the S3/mirror endpoint and app-update.yml use the same build input.
test.each([
  { build: "no feed", feed: undefined, define: "null" },
  { build: "an empty feed", feed: "", define: "null" },
  {
    build: "a feed",
    feed: "  https://updates.example.test/loginom/  ",
    define: JSON.stringify("https://updates.example.test/loginom/"),
  },
])("a build with $build gives the main bundle the product update feed $define", async ({ feed, define }) => {
  const previous = process.env.LOGINOM_AI_AGENT_UPDATE_FEED

  try {
    if (feed === undefined) delete process.env.LOGINOM_AI_AGENT_UPDATE_FEED
    else process.env.LOGINOM_AI_AGENT_UPDATE_FEED = feed

    for (const command of ["build", "serve"] as const)
      expect((await load(command)).config.main?.define?.LOGINOM_AI_AGENT_UPDATE_FEED).toBe(define)
  } finally {
    delete process.env.LOGINOM_AI_AGENT_UPDATE_FEED

    if (previous !== undefined) process.env.LOGINOM_AI_AGENT_UPDATE_FEED = previous
  }
})

test("injects product GitHub endpoints but never fixture trust into a release build", async () => {
  const key = generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }).toString()
  const env = {
    LOGINOM_AI_AGENT_UPDATE_GITHUB_API: " https://api.example.test/releases ",
    LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD: " https://download.example.test/assets/ ",
    LOGINOM_AI_AGENT_UPDATE_TEST_BUILD: "1",
    LOGINOM_AI_AGENT_UPDATE_TEST_PUBLIC_KEY: key,
    GITHUB_ACTIONS: "true",
    GITHUB_WORKFLOW_REF: "owner/repo/.github/workflows/release.yml@refs/tags/v0.5.0",
  }
  const previous = Object.keys(env).map((key) => [key, process.env[key]] as const)
  Object.assign(process.env, env)
  try {
    const release = (await load("build")).config.main?.define
    expect(release?.LOGINOM_AI_AGENT_UPDATE_GITHUB_API).toBe(
      JSON.stringify(env.LOGINOM_AI_AGENT_UPDATE_GITHUB_API.trim()),
    )
    expect(release?.LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD).toBe(
      JSON.stringify(env.LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD.trim()),
    )
    expect(release?.LOGINOM_AI_AGENT_UPDATE_TEST_PUBLIC_KEY).toBe("null")
    process.env.GITHUB_WORKFLOW_REF = "owner/repo/.github/workflows/loginom-windows.yml@refs/heads/fixture"
    expect((await load("build")).config.main?.define?.LOGINOM_AI_AGENT_UPDATE_TEST_PUBLIC_KEY).toBe(JSON.stringify(key))
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("cross-builds the main process with one Effect runtime and leaves terminal PTY in the CLI", async () => {
  for (const name of bundled) {
    expect(Object.keys(pkg.dependencies)).not.toContain(name)
  }

  const previousTarget = process.env.LOGINOM_AI_AGENT_TARGET
  const previousFeed = process.env.LOGINOM_AI_AGENT_UPDATE_FEED
  // Build against the opposite architecture to prove cross-packaging resolves the target's native package, not the host's.
  const crossTarget = process.arch === "arm64" ? "windows-x64" : "windows-arm64"

  try {
    process.env.LOGINOM_AI_AGENT_TARGET = crossTarget
    process.env.LOGINOM_AI_AGENT_UPDATE_FEED = "https://updates.example.test/loginom/"
    const result = await load("build")

    if (!result.config.main) throw new Error("Missing main-process build configuration")

    const config = await new MainConfigFactory(
      result.config.main,
      { configFile: false, mode: "production" },
      { root: import.meta.dirname },
    ).build()

    config.build = { ...config.build, minify: false, write: false }
    config.logLevel = "silent"
    const output = await build(config)

    const chunks = (Array.isArray(output) ? output : [output]).flatMap((item) =>
      "output" in item ? item.output.filter((entry) => entry.type === "chunk") : [],
    )

    expect(chunks.length).toBeGreaterThan(0)
    // Resource resolution must not depend on which lazy entry owns DesktopPaths.
    expect(chunks.every((chunk) => !chunk.fileName.includes("/"))).toBe(true)
    const imports = chunks.flatMap((chunk) => [...chunk.imports, ...chunk.dynamicImports])
    const modules = chunks.flatMap((chunk) => Object.keys(chunk.modules))

    for (const name of bundled) {
      expect(imports.filter((id) => id === name || id.startsWith(`${name}/`))).toEqual([])
      expect(modules.some((id) => id.includes(`/node_modules/${name}/`))).toBe(true)
    }

    const effect = modules.filter((id) => id.includes("/node_modules/effect/"))
    expect(new Set(effect.map((id) => id.split("/node_modules/effect/")[0])).size).toBe(1)
    expect(new Set(effect).size).toBe(effect.length)
    expect(imports).toContain("electron")
    expect(imports).toContain("node:sqlite")
    expect(chunks.some((chunk) => chunk.dynamicImports.includes("@zip.js/zip.js"))).toBe(true)
    expect(imports.filter((id) => id.startsWith("@lydell/node-pty"))).toEqual([])
    expect(modules.some((id) => id.includes("/node_modules/@lydell/node-pty"))).toBe(false)
    expect(modules.some((id) => id.includes("/node_modules/msgpackr"))).toBe(false)
    expect(chunks.some((chunk) => chunk.code.includes("msgpackr"))).toBe(false)
    // Loginom AI Agent (B4.12): the bundler folds the define into packages/product, so Product.updateFeed is the feed.
    const productFeed = /updateFeed: "https:\/\/updates\.example\.test\/loginom\/"/
    expect(chunks.some((chunk) => productFeed.test(chunk.code))).toBe(true)
  } finally {
    delete process.env.LOGINOM_AI_AGENT_TARGET
    delete process.env.LOGINOM_AI_AGENT_UPDATE_FEED

    if (previousTarget !== undefined) process.env.LOGINOM_AI_AGENT_TARGET = previousTarget

    if (previousFeed !== undefined) process.env.LOGINOM_AI_AGENT_UPDATE_FEED = previousFeed
  }
}, 30_000)

// Loginom AI Agent (Desktop browser recovery): only the main process consumes this build setting.
test.each([
  { channel: "beta", override: undefined, expected: true },
  { channel: "prod", override: "", expected: true },
  { channel: "latest", override: undefined, expected: true },
  { channel: "beta", override: "0", expected: false },
  { channel: "prod", override: "0", expected: false },
  { channel: "dev", override: undefined, expected: false },
  { channel: "dev", override: "1", expected: true },
])("browser recovery build for $channel with override $override", async ({ channel, override, expected }) => {
  const keys = ["LOGINOM_AI_AGENT_CHANNEL", "LOGINOM_AI_AGENT_BROWSER_RECOVERY"]
  const previous = keys.map((key) => [key, process.env[key]] as const)
  try {
    process.env.LOGINOM_AI_AGENT_CHANNEL = channel
    if (override === undefined) delete process.env.LOGINOM_AI_AGENT_BROWSER_RECOVERY
    else process.env.LOGINOM_AI_AGENT_BROWSER_RECOVERY = override
    expect((await load("build")).config.main?.define?.LOGINOM_AI_AGENT_DESKTOP_RECOVERY).toBe(String(expected))
    expect((await load("serve")).config.main?.define?.LOGINOM_AI_AGENT_DESKTOP_RECOVERY).toBe("false")
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

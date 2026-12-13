import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { writeCliManifest } from "@loginom-ai-agent/loginom-host/cli-manifest"
import release from "../../product/loginom-release.json"
import { copyProductSkillsFixture } from "../../loginom-host/test/fixtures/product-skills"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import { CliProfile } from "../src/profile"
import { CliResources } from "../src/resources"
import { LOGINOM_AI_AGENT_VERSION } from "../src/version"
import { isolatedEnv } from "./fixture/environment"

// Loginom AI Agent (B2.7a2, B2.7a2b, G5): the server of a built product CLI takes `LOGINOM_AI_AGENT_RESOURCES` from the
// artifact next to its binary only when every file matches `cli-manifest.json`, and does not start otherwise, as 0.4
// `standalone-bundle.ts` did. The fixture has the Linux layout of `loginom-host/script/build-cli.ts` with the real
// product skills; Node and the Host entry are placeholders. Windows also checks PE headers and macOS the Keychain
// helper, so Linux only.
const cli = path.join(import.meta.dir, "..")
const roots: string[] = []
const complete = { root: "", resources: "", executable: "" }

afterAll(async () => {
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe.skipIf(process.platform !== "linux")("CLI resources", () => {
  beforeAll(async () => {
    Object.assign(complete, await artifact())
  }, 60_000)

  test("a complete artifact gives the server its resources", async () => {
    expect(await CliResources.locate(complete.executable)).toBe(complete.resources)
    const env: NodeJS.ProcessEnv = {}
    await Effect.runPromise(CliResources.apply(env, complete.executable))
    expect(env.LOGINOM_AI_AGENT_RESOURCES).toBe(complete.resources)
  })

  test("an explicit value is used as is, even next to a complete artifact", async () => {
    const env: NodeJS.ProcessEnv = { LOGINOM_AI_AGENT_RESOURCES: "/explicit/resources" }
    await Effect.runPromise(CliResources.apply(env, complete.executable))
    expect(env.LOGINOM_AI_AGENT_RESOURCES).toBe("/explicit/resources")
  })

  test.each([
    [
      "the Host entry is missing",
      (root: string) => fs.rm(path.join(root, "resources/loginom/host/node-host.mjs")),
      "LOGINOM_MANIFEST_PAYLOAD_MISMATCH",
    ],
    [
      "a product skill changed",
      (root: string) => fs.appendFile(path.join(root, "resources/loginom/skills/loginom-automation/SKILL.md"), "\n"),
      "LOGINOM_MANIFEST_PAYLOAD_MISMATCH",
    ],
    [
      "a file was added",
      (root: string) => Bun.write(path.join(root, "resources/loginom/bin/extra"), "extra"),
      "LOGINOM_MANIFEST_PAYLOAD_MISMATCH",
    ],
    ["the manifest is missing", (root: string) => fs.rm(path.join(root, "cli-manifest.json")), "ENOENT"],
  ])("an artifact where %s is refused", async (_, damage, reason) => {
    const root = await copy()
    await damage(root)
    await expectRefused(root, reason)
  })

  // What the server needs must be there even when the manifests describe the artifact accurately: Node and the Host
  // entry (B2.3), the product skills (B2.4). Both manifests are written again without them.
  test.each([
    ["resources/loginom/bin/node", "LOGINOM_MANIFEST_INCOMPLETE"],
    ["resources/loginom/host/node-host.mjs", "LOGINOM_MANIFEST_INCOMPLETE"],
    ["resources/loginom/skills", "LOGINOM_PRODUCT_SKILLS_INCOMPLETE"],
  ])("an artifact staged without %s is refused", async (file, reason) => {
    const root = await copy()
    await fs.rm(path.join(root, file), { recursive: true })
    await manifests(root)
    await expectRefused(root, reason)
  })

  test("a CLI run from source has no artifact", async () => {
    expect(await CliResources.locate(process.execPath)).toBeUndefined()
    const env: NodeJS.ProcessEnv = {}
    await Effect.runPromise(CliResources.apply(env))
    expect(env.LOGINOM_AI_AGENT_RESOURCES).toBeUndefined()
  })
})

// The server itself: a CLI run from source starts without resources, and a built one starts only with its whole
// artifact. Bun hard-linked as `bin/loginom-ai-agent-cli` of the fixture stands in for the compiled binary:
// `process.execPath` is then the artifact's binary, while the CLI still runs from source.
describe.skipIf(process.platform !== "linux")("serve of the product CLI", () => {
  const built = { root: "", executable: "" }

  beforeAll(async () => {
    Object.assign(built, await artifact(process.execPath))
  }, 60_000)

  test("from source, serve starts without resources", async () => {
    const result = await serve(process.execPath)
    expect(result.url).toBeDefined()
  }, 60_000)

  test("built, serve starts with a complete artifact", async () => {
    const result = await serve(built.executable)
    expect(result.url).toBeDefined()
  }, 60_000)

  test.each([
    { enabled: true, browser: "present", explicitResources: false, expected: true },
    { enabled: true, browser: "omitted", explicitResources: false, expected: undefined },
    { enabled: true, browser: "missing chrome", explicitResources: false, expected: undefined },
    { enabled: true, browser: "missing icudtl.dat", explicitResources: false, expected: undefined },
    { enabled: true, browser: "resized icudtl.dat", explicitResources: false, expected: undefined },
    { enabled: true, browser: "changed icudtl.dat", explicitResources: false, expected: undefined },
    { enabled: false, browser: "omitted", explicitResources: false, expected: false },
    { enabled: true, browser: "present", explicitResources: true, expected: false },
  ])("built, serve gates Host browser recovery: %p", async ({ enabled, browser, explicitResources, expected }) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("LOGINOM_AI_AGENT_TEST_NODE_REQUIRED")
    const { executable, resources, root } = await artifact(process.execPath)
    const hostNode = path.join(resources, "bin/node")
    await fs.unlink(hostNode)
    await fs.link(node, hostNode).catch(() => fs.copyFile(node, hostNode))
    await Bun.write(path.join(resources, "host/node-host.mjs"), `
      import { writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      writeFileSync(new URL('host-spawned', import.meta.url), '')
      process.on('message', (m) => {
        if (m.method === 'start') {
          writeFileSync(join(m.input.root, 'browser-recovery.json'), JSON.stringify(m.input.browserRecovery ?? null))
          process.send({ id: m.id, result: { protocol: 1, ready: true, pid: process.pid } })
        }
        if (m.method === 'close') process.send({ id: m.id, result: { closed: true } }, () => process.disconnect())
      })
    `)
    const browserPath = "browsers/chromium-fixture/chrome-linux64/chrome"
    const browserBytes = "Chromium fixture"
    const icuPath = path.join(resources, path.dirname(browserPath), "icudtl.dat")
    const icuBytes = "ICU fixture"
    if (browser !== "omitted") {
      await Bun.write(path.join(resources, browserPath), browserBytes)
      await Bun.write(icuPath, icuBytes)
      await fs.chmod(path.join(resources, browserPath), 0o755)
    }
    await manifests(
      root,
      enabled,
      browser === "omitted" ? undefined : {
        browser: browserPath,
        browserSha256: Bun.CryptoHasher.hash("sha256", browserBytes, "hex"),
      },
    )
    const damage = new Map([
      ["missing chrome", () => fs.rm(path.join(resources, browserPath))],
      ["missing icudtl.dat", () => fs.rm(icuPath)],
      ["resized icudtl.dat", () => fs.writeFile(icuPath, "short")],
      ["changed icudtl.dat", () => fs.writeFile(icuPath, "x".repeat(icuBytes.length))],
    ]).get(browser)
    if (damage) {
      // The outer inventory agrees with disk. The inner manifest still describes the complete bundle.
      await damage()
      await writeArtifactManifest(root, enabled)
    }
    const result = await serve(executable, enabled, explicitResources ? resources : undefined)
    expect(await Bun.file(path.join(resources, "host/host-spawned")).exists()).toBe(expected !== undefined)
    if (expected === undefined) {
      expect(result.stderr).toContain("LOGINOM_BUNDLE_INCOMPLETE")
      expect(result.stderr).toContain("LOGINOM_MANIFEST_BROWSER_INCOMPLETE")
      expect(result.url).toBeUndefined()
      expect(result.code).not.toBe(0)
      expect(await Bun.file(path.join(result.profile, "loginom/browser-recovery.json")).exists()).toBe(false)
      return
    }
    if (!result.url) throw new Error(result.stderr)
    expect(await Bun.file(path.join(result.profile, "loginom/browser-recovery.json")).json()).toBe(expected)
  }, 60_000)

  test("built, serve refuses an artifact with a changed product skill", async () => {
    const skill = path.join(built.root, "resources/loginom/skills/loginom-automation/SKILL.md")
    const original = await fs.readFile(skill)
    await fs.appendFile(skill, "\n")
    const result = await serve(built.executable).finally(() => fs.writeFile(skill, original))
    expect(result.url).toBeUndefined()
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("LOGINOM_BUNDLE_INCOMPLETE")
    expect(result.stderr).toContain("LOGINOM_MANIFEST_PAYLOAD_MISMATCH")
  }, 60_000)
})

async function artifact(binary?: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cli-resources-")))
  roots.push(root)
  const resources = path.join(root, "resources", "loginom")
  const executable = path.join(root, "bin", "loginom-ai-agent-cli")
  await Promise.all(
    ["resources/loginom/bin/node", "resources/loginom/host/node-host.mjs"].map((file) =>
      Bun.write(path.join(root, file), file),
    ),
  )
  if (!binary) await Bun.write(executable, "fixture")
  // A hard link keeps `process.execPath` in the artifact; across file systems a copy does the same.
  if (binary) await fs.mkdir(path.dirname(executable), { recursive: true })
  if (binary) await fs.link(binary, executable).catch(() => fs.copyFile(binary, executable))
  await copyProductSkillsFixture(resources)
  await manifests(root)
  return { root, resources, executable }
}

// The resource inventory and the artifact manifest, as `build-cli.ts` writes them.
async function manifests(root: string, browserRecovery?: boolean, browser?: { browser: string; browserSha256: string }) {
  const resources = path.join(root, "resources", "loginom")
  await Bun.write(
    path.join(resources, "resource-manifest.json"),
    JSON.stringify({
      protocol: 1,
      node: "bin/node",
      nodeVersion: release.nodeVersion,
      ...browser,
      files: await resourceInventory(resources),
    }),
  )
  await writeArtifactManifest(root, browserRecovery)
}

async function writeArtifactManifest(root: string, browserRecovery?: boolean) {
  await writeCliManifest(root, {
    version: LOGINOM_AI_AGENT_VERSION,
    channel: "dev",
    browserRecovery,
    platform: process.platform,
    arch: process.arch,
    sourceCommit: "a".repeat(40),
    sourceTreeSha256: "b".repeat(64),
    sourceDirty: true,
    dependencies: {},
  })
}

async function copy() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cli-resources-damaged-"))
  roots.push(root)
  await fs.cp(complete.root, root, { recursive: true, verbatimSymlinks: true })
  return root
}

async function expectRefused(root: string, reason: string) {
  const executable = path.join(root, "bin", "loginom-ai-agent-cli")
  await expect(CliResources.locate(executable)).rejects.toThrow("LOGINOM_BUNDLE_INCOMPLETE")
  const env: NodeJS.ProcessEnv = {}
  await expect(Effect.runPromise(CliResources.apply(env, executable))).rejects.toThrow(reason)
  expect(env.LOGINOM_AI_AGENT_RESOURCES).toBeUndefined()
}

// `serve --port 0` of the product CLI entry in a fresh profile: the URL once it listens, or its exit code and stderr.
async function serve(executable: string, browserRecovery?: boolean, resources?: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cli-resources-serve-")))
  roots.push(root)
  // The CLI entry needs the preload from this package's bunfig.toml.
  const profile = path.join(root, "profile")
  const paths = CliProfile.apply(isolatedEnv(root, { LOGINOM_AI_AGENT_CLI_PROFILE: profile }))
  await Bun.write(path.join(paths.config, "loginom-ai-agent.json"), JSON.stringify({ model: "test/no-model" }))
  const define = browserRecovery === undefined ? [] : ["--define", `LOGINOM_AI_AGENT_CLI_BROWSER_RECOVERY=${browserRecovery}`]
  const child = Bun.spawn([executable, ...define, path.join(cli, "src/loginom-cli.ts"), "serve", "--port", "0"], {
    cwd: cli,
    env: isolatedEnv(root, {
      LOGINOM_AI_AGENT_CLI_PROFILE: profile,
      LOGINOM_AI_AGENT_BROWSER_RECOVERY: "1",
      LOGINOM_AI_AGENT_PASSWORD: "cli-resources-test",
      LOGINOM_AI_AGENT_RESOURCES: resources,
    }),
    stdout: "pipe",
    stderr: "pipe",
  })
  const stderr = new Response(child.stderr).text()
  const decoder = new TextDecoder()
  const output = { text: "" }
  for await (const chunk of child.stdout) {
    output.text += decoder.decode(chunk)
    const url = /server listening on (http:\/\/\S+)/.exec(output.text)?.[1]
    if (!url) continue
    child.kill("SIGTERM")
    await child.exited
    return { url, profile, code: undefined, stderr: await stderr }
  }
  return { url: undefined, profile, code: await child.exited, stderr: await stderr }
}

// Loginom AI Agent (Desktop browser recovery): service launches are distinct from standalone CLI artifacts.
test.each([
  { name: "Desktop service", build: "opencode", expected: true },
  { name: "source service", build: undefined, expected: false },
  { name: "standalone CLI", build: "loginom-ai-agent-cli", expected: false },
  { name: "explicit opt-out", build: "opencode", recovery: "0", expected: false },
  { name: "public flag alone", build: "opencode", recovery: "", expected: false },
  { name: "unowned service", build: "opencode", owner: "", expected: false },
  { name: "no Desktop resources", build: "opencode", resources: "", expected: false },
  { name: "another identity", build: "opencode", identity: "other", expected: false },
  { name: "ordinary server", build: "opencode", mode: "default", expected: false },
])("browser recovery for $name", async (input) => {
  const define = input.build ? ["--define", `LOGINOM_AI_AGENT_CLI_NAME=${JSON.stringify(input.build)}`] : []
  const child = Bun.spawn(
    [
      process.execPath,
      ...define,
      "--eval",
      `import { CliResources } from "./src/resources"
       console.log(CliResources.desktopRecovery(${JSON.stringify(input.mode ?? "service")}))`,
    ],
    {
      cwd: cli,
      env: {
        ...process.env,
        LOGINOM_AI_AGENT_BROWSER_RECOVERY: "1",
        LOGINOM_AI_AGENT_DESKTOP_RECOVERY: input.recovery ?? "1",
        LOGINOM_AI_AGENT_RESOURCES: input.resources ?? "fixture/resources",
        LOGINOM_AI_AGENT_SERVICE_IDENTITY: input.identity ?? "desktop",
        LOGINOM_AI_AGENT_SERVICE_OWNER: input.owner ?? "fixture/owner",
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  )
  expect(await child.exited).toBe(0)
  expect((await new Response(child.stdout).text()).trim()).toBe(String(input.expected))
})

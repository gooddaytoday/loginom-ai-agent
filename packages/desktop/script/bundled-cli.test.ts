import { afterEach, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Product } from "@loginom-ai-agent/product"
import { getCurrentCli } from "./utils"

// Loginom AI Agent: every channel bundles the CLI built from packages/cli. Without that build, dev and beta used to
// download OpenCode's CLI from npm (`@opencode/cli-*`, found in B4.7c); now each channel fails and names the build.
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// The `bun` that records installs is a shell script.
const posix = test.skipIf(process.platform === "win32")

posix.each(["dev", "beta", "prod"])(
  "the %s channel without a built CLI fails and downloads nothing",
  async (channel) => {
    const root = await temporary()
    // A `bun` first on PATH records any package install the build would start.
    await Bun.write(
      path.join(root, "bin", "bun"),
      `#!/bin/sh\necho "$@" >> "${path.join(root, "bun-calls")}"\nexit 1\n`,
    )
    await chmod(path.join(root, "bin", "bun"), 0o755)
    const dest = path.join(root, "resources", Product.cliExecutable)

    const child = Bun.spawn(
      [
        process.execPath,
        "--eval",
        `const { copyBuiltCliToResources } = await import(${JSON.stringify(path.join(import.meta.dir, "utils.ts"))})
await copyBuiltCliToResources(${JSON.stringify(path.join(root, "dist"))}, ${JSON.stringify(dest)})`,
      ],
      {
        cwd: path.join(import.meta.dir, ".."),
        env: {
          ...process.env,
          LOGINOM_AI_AGENT_CHANNEL: channel,
          PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )

    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
    const directory = getCurrentCli().package.replace("@opencode/", "")
    expect(await Bun.file(path.join(root, "bun-calls")).exists()).toBe(false)
    expect(code).not.toBe(0)
    expect(stderr).toContain(
      `Desktop bundles the CLI built from packages/cli, and ${path.join(root, "dist", directory)}`,
    )
    expect(stderr).toContain(
      `LOGINOM_AI_AGENT_TARGET=${directory.replace("cli-", "")} bun run --cwd packages/cli build`,
    )
    expect(await readdir(root)).not.toContain("resources")
  },
)

// The executable fixture is a shell script. macOS packaging needs a signable Mach-O.
test.skipIf(process.platform !== "linux").each([
  { packageVersion: "0.5.0", binaryVersion: "0.5.0", error: "" },
  { packageVersion: "2.3.0", binaryVersion: "0.5.0", error: "Bundled CLI package version" },
  { packageVersion: "0.5.0", binaryVersion: "2.3.0", error: "CLI version mismatch" },
])("Desktop 0.5.0 with a CLI package $packageVersion and binary $binaryVersion", async ({
  packageVersion,
  binaryVersion,
  error,
}) => {
  const root = await temporary()
  const built = path.join(root, "dist", getCurrentCli().package.replace("@opencode/", ""))
  await Bun.write(path.join(built, "package.json"), JSON.stringify({ version: packageVersion }))
  const binary = path.join(built, "bin", "opencode")
  await Bun.write(binary, `#!/bin/sh\ntest "$1" = --version || exit 1\necho "${Product.cliExecutable} v${binaryVersion}"\n`)
  await mkdir(path.join(root, "resources"))
  const dest = path.join(root, "resources", Product.cliExecutable)
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `import { copyBuiltCliToResources } from ${JSON.stringify(path.join(import.meta.dir, "utils.ts"))}
await copyBuiltCliToResources(${JSON.stringify(path.join(root, "dist"))}, ${JSON.stringify(dest)})`,
    ],
    { env: { ...process.env, LOGINOM_AI_AGENT_VERSION: "0.5.0" }, stderr: "pipe" },
  )

  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
  const versionFile = Bun.file(`${dest}.version`)
  if (error) {
    expect(code).not.toBe(0)
    expect(stderr).toContain(error)
    expect(await versionFile.exists()).toBe(false)
  } else {
    expect(stderr).toBe("")
    expect(code).toBe(0)
    expect(await versionFile.text()).toBe("0.5.0")
  }
})

// electron-vite loads electron.vite.config.ts, and so script/utils.ts, with the Node on PATH, not with Bun. A Bun-only
// import there (`exists` of node:fs/promises) broke the Linux candidate build on CI (B5.1h).
test.skipIf(!process.env.LOGINOM_AI_AGENT_TEST_NODE)("script/utils.ts loads under Node", () => {
  const result = Bun.spawnSync([process.env.LOGINOM_AI_AGENT_TEST_NODE!, "-e", 'import("./script/utils.ts")'], {
    cwd: path.resolve(import.meta.dir, ".."),
    stderr: "pipe",
  })
  expect(result.stderr.toString()).not.toContain("SyntaxError")
  expect(result.exitCode).toBe(0)
})

async function temporary() {
  const root = await mkdtemp(path.join(os.tmpdir(), "desktop-bundled-cli-"))
  roots.push(root)

  return root
}

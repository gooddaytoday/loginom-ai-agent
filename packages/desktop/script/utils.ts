import { existsSync } from "node:fs"
import { chmod, copyFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Option, Schema } from "effect"
import { Product } from "@loginom-ai-agent/product"

const Manifest = Schema.fromJsonString(Schema.Struct({ version: Schema.NonEmptyString }))

export type Channel = "dev" | "beta" | "prod"

// Loginom AI Agent (Desktop browser recovery): main bundle and release inventory must use the same build input.
export function resolveBrowserRecovery(channel: Channel | "local") {
  const flag = process.env.LOGINOM_AI_AGENT_BROWSER_RECOVERY
  if (flag) return flag === "1"
  return channel === "beta" || channel === "prod"
}

export function resolveChannel(): Channel {
  const raw = process.env.LOGINOM_AI_AGENT_CHANNEL

  if (raw === "dev" || raw === "beta" || raw === "prod") return raw

  if (raw === "latest") return "prod"

  return "dev"
}

export const CLI_BINARIES: Array<{ target: string; package: string; os: string; cpu: string }> = [
  {
    target: "darwin-arm64",
    package: "@opencode/cli-darwin-arm64",
    os: "darwin",
    cpu: "arm64",
  },
  {
    target: "darwin-x64",
    package: "@opencode/cli-darwin-x64-baseline",
    os: "darwin",
    cpu: "x64",
  },
  {
    target: "windows-arm64",
    package: "@opencode/cli-windows-arm64",
    os: "win32",
    cpu: "arm64",
  },
  {
    target: "windows-x64",
    package: "@opencode/cli-windows-x64-baseline",
    os: "win32",
    cpu: "x64",
  },
  {
    target: "linux-x64",
    package: "@opencode/cli-linux-x64-baseline",
    os: "linux",
    cpu: "x64",
  },
  {
    target: "linux-arm64",
    package: "@opencode/cli-linux-arm64",
    os: "linux",
    cpu: "arm64",
  },
]

function nativeTarget() {
  const { platform, arch } = process

  if (platform === "darwin") return arch === "arm64" ? "darwin-arm64" : "darwin-x64"

  if (platform === "win32") return arch === "arm64" ? "windows-arm64" : "windows-x64"

  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux-x64"
  throw new Error(`Unsupported platform: ${platform}/${arch}`)
}

export function getCurrentCli(target = process.env.LOGINOM_AI_AGENT_TARGET ?? nativeTarget()) {
  const binaryConfig = CLI_BINARIES.find((item) => item.target === target)

  if (!binaryConfig) throw new Error(`CLI configuration not available for target '${target}'`)

  return binaryConfig
}

// Loginom AI Agent (B4.7): the bundled CLI and its version file carry the product name, as the CLI did in 0.4.
// Every channel bundles the CLI built from packages/cli, as 0.4 built it from source: the CLI that npm publishes
// (`@opencode/cli-*`) is OpenCode's.
export async function copyBuiltCliToResources(root: string, dest = windowsify(`resources/${Product.cliExecutable}`)) {
  const cli = getCurrentCli()
  const directory = cli.package.replace("@opencode/", "")

  if (!existsSync(join(root, directory)))
    throw new Error(
      `Desktop bundles the CLI built from packages/cli, and ${join(root, directory)} is missing. Build it first: ` +
        `LOGINOM_AI_AGENT_TARGET=${directory.replace("cli-", "")} bun run --cwd packages/cli build`,
    )
  await copyCliToResources(join(root, directory), dest)
}

// The package directory is an npm package: its package.json version is the string the executable
// prints for --version. Writing it next to the executable spares the desktop a ~400 ms spawn of the
// 200 MB binary on first launch.
async function copyCliToResources(pkg: string, dest: string) {
  const manifest = Option.getOrUndefined(
    Schema.decodeUnknownOption(Manifest)(await Bun.file(join(pkg, "package.json")).text()),
  )

  if (!manifest) throw new Error(`Bundled CLI package has no version: ${pkg}`)
  const expected = process.env.LOGINOM_AI_AGENT_VERSION
  if (expected && manifest.version !== expected)
    throw new Error(`Bundled CLI package version ${manifest.version} does not match candidate version ${expected}`)

  const cli = getCurrentCli()
  await copyFile(join(pkg, "bin", cli.os === "win32" ? "opencode.exe" : "opencode"), dest)
  await prepareCli(dest)
  // Cross-packaging verifies the executable on the target runner after extraction.
  if (expected && cli.os === process.platform && cli.cpu === process.arch) {
    const { assertCliVersion } = await import("../../loginom-host/script/assert-cli-version")
    await assertCliVersion(dest, expected)
  }
  await Bun.write(versionFile(dest), manifest.version)
}

export function versionFile(cli: string) {
  return join(dirname(cli), `${Product.cliExecutable}.version`)
}

async function prepareCli(dest: string) {
  const { $ } = await import("bun")

  if (process.platform !== "win32") await chmod(dest, 0o755)

  if (process.platform === "darwin") await $`codesign --force --sign - ${dest}`
}

export function windowsify(path: string) {
  if (path.endsWith(".exe")) return path

  return `${path}${process.platform === "win32" ? ".exe" : ""}`
}

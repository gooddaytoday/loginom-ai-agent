import { parseArgs } from "node:util"
import { dirname, join, resolve } from "node:path"
import { readdir, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { $ } from "bun"
import { Schema } from "effect"
import { Product, desktopScheme, productName, productSlug } from "@loginom-ai-agent/product"
import { decodeManifest, fileHash, hash, WindowsSigning } from "./manifest"
import { macSigning } from "./mac-signing"
import { verifyDesktopMetadata } from "./verify-identity"
import pins from "../../../product/loginom-release.json"
// Loginom AI Agent (Desktop browser recovery)
import { resolveBrowserRecovery } from "../../script/utils"

const args = parseArgs({
  args: process.argv.slice(2),
  options: Object.fromEntries(
    ["target", "version", "channel", "dist", "resources", "output", "windows-signing"].map((key) => [
      key,
      { type: "string" as const },
    ]),
  ),
  strict: true,
}).values
if (
  !["linux-x64", "win32-x64", "darwin-arm64"].includes(args.target ?? "") ||
  !args.version ||
  !["dev", "beta", "prod"].includes(args.channel ?? "") ||
  !args.dist ||
  !args.resources ||
  !args.output
)
  throw Error(
    "Required: --target linux-x64|win32-x64|darwin-arm64 --version <version> --channel dev|beta|prod --dist <directory> --resources <directory> --output <file>",
  )
const platform = args.target === "darwin-arm64" ? "darwin" : args.target === "linux-x64" ? "linux" : "win32"
const mac = platform === "darwin"
const policyFile = args["windows-signing"]
if ((platform === "win32") !== !!policyFile) throw Error("Windows manifests require --windows-signing <file>")
const signing = policyFile
  ? Schema.decodeUnknownSync(WindowsSigning, { onExcessProperty: "error" })(await Bun.file(policyFile).json())
  : mac
    ? macSigning()
    : { status: "unsigned", identity: null, notarized: false }
const channel = args.channel as "dev" | "beta" | "prod"
const target = args.target as "linux-x64" | "win32-x64" | "darwin-arm64"
const root = resolve(import.meta.dir, "../../../..")
const dirty = !!(await $`git status --porcelain --untracked-files=all`.cwd(root).text()).trim()
// A published candidate must be reproducible, including every previously untracked build input.
if (dirty) throw Error("Commit the complete build inputs before writing the release manifest")
const resources = resolve(args.resources)
const staged = await Bun.file(join(resources, "resource-manifest.json")).json()
if (staged.target !== target) throw Error("RELEASE_RESOURCES_TARGET_MISMATCH")
const application = dirname(resources)
await verifyDesktopMetadata(join(application, "app.asar"), { channel, version: args.version, platform })
const catalog = await Bun.file(join(resources, "runtime/client/node_modules/playwright-core/browsers.json")).json()
const electron = resolve(
  dirname(fileURLToPath(import.meta.resolve("electron"))),
  process.platform === "darwin"
    ? "dist/Electron.app/Contents/MacOS/Electron"
    : `dist/electron${process.platform === "win32" ? ".exe" : ""}`,
)
const electronVersions = JSON.parse(
  await $`${electron} -p ${"JSON.stringify(process.versions)"}`
    .env({ ...process.env, ELECTRON_RUN_AS_NODE: "1" })
    .text(),
)
const artifacts = await Promise.all(
  (await readdir(args.dist))
    .filter(
      (name) =>
        name.endsWith("-source.tar.gz") ||
        name.endsWith(".blockmap") ||
        (mac
          ? name.endsWith(".dmg") || name.endsWith(".zip")
          : target === "linux-x64"
            ? name.endsWith(".deb") || name.endsWith(".AppImage")
            : name.endsWith(".exe")),
    )
    .sort()
    .map(async (file) => ({
      file,
      kind: file.endsWith(".blockmap")
        ? "updater-metadata"
        : file.endsWith(".deb")
        ? "deb"
        : file.endsWith(".AppImage")
          ? "appimage"
          : file.endsWith(".exe")
            ? "nsis"
            : file.endsWith(".dmg")
              ? "dmg"
              : file.endsWith(".zip")
                ? "zip"
                : "source",
      bytes: Bun.file(join(args.dist!, file)).size,
      sha256: await fileHash(join(args.dist!, file)),
    })),
)
if (mac && !["dmg", "zip"].every((kind) => artifacts.some((file) => file.kind === kind)))
  throw Error("Both DMG and ZIP are required")
if (!artifacts.some((file) => file.kind === "source")) throw Error("Corresponding source archive is required")
if (
  !artifacts.some((file) =>
    mac
      ? file.kind === "dmg"
      : target === "linux-x64"
        ? file.kind === "deb" || file.kind === "appimage"
        : file.kind === "nsis",
  )
)
  throw Error("Target installer artifact is required")
const source = await fileHash(join(root, "docs/migration/source-map.json"))
const manifest = decodeManifest({
  schemaVersion: 1,
  version: args.version,
  channel,
  browserRecovery: resolveBrowserRecovery(channel),
  builtAt: new Date().toISOString(),
  source: {
    commit: (await $`git rev-parse HEAD`.cwd(root).text()).trim(),
    dirty: false,
    patchSha256: null,
    inputsManifestSha256: hash(
      JSON.stringify({
        runtime: pins,
        actionManifestUri: staged.actionManifestUri,
        actionManifestSha256: staged.actionManifestSha256,
      }),
    ),
    importSha256: source,
  },
  target: {
    platform,
    arch: mac ? "arm64" : "x64",
    minimumOS: mac ? "14.0" : target === "linux-x64" ? "Ubuntu 22.04; Debian 12" : "Windows 11 x64",
    backend: "v1",
  },
  build: {
    os: process.platform,
    arch: process.arch,
    bun: Bun.version,
    lockSha256: await fileHash(join(root, "bun.lock")),
  },
  runtime: {
    electron: electronVersions.electron,
    electronNode: electronVersions.node,
    node: pins.nodeVersion,
    playwright: pins.playwright,
    playwrightMcp: pins.playwrightMcp,
    chromiumVersion: catalog.browsers.find((item: { name: string }) => item.name === "chromium").browserVersion,
    chromiumRevision: pins.chromiumRevision,
    catalogSha256: staged.actionManifestSha256,
    resourcesSha256: await fileHash(join(resources, "resource-manifest.json")),
  },
  product: {
    name: productName(channel),
    appId: Product.channels[channel],
    executable: productSlug(channel),
    uriScheme: desktopScheme(channel),
  },
  paths: mac
    ? {
        executor: "Contents/Resources/loginom/runtime/src/managed-entry.mjs",
        node: "Contents/Resources/loginom/bin/node",
        chromium:
          "Contents/Resources/loginom/" + (await Bun.file(join(resources, "resource-manifest.json")).json()).browser,
        config: `~/Library/Application Support/${Product.channels[channel]}`,
        data: "${XDG_DATA_HOME:-~/.local/share}/" + productSlug(channel),
        cache: "${XDG_CACHE_HOME:-~/.cache}/" + productSlug(channel),
        state: `${"${XDG_STATE_HOME:-~/Library/Application Support/"}${Product.channels[channel]}}/${productSlug(channel)}`,
        logs: `~/Library/Application Support/${Product.channels[channel]}/logs`,
        profiles: `~/Library/Application Support/${Product.channels[channel]}/loginom/runtime`,
        secretStore: "electron-safeStorage-keychain",
      }
    : target === "linux-x64"
      ? {
          executor: "resources/loginom/runtime/src/managed-entry.mjs",
          node: `resources/loginom/${staged.node}`,
          chromium: `resources/loginom/${staged.browser}`,
          config: `${"${XDG_CONFIG_HOME:-~/.config}"}/${Product.channels[channel]}`,
          data: "${XDG_DATA_HOME:-~/.local/share}/" + productSlug(channel),
          cache: "${XDG_CACHE_HOME:-~/.cache}/" + productSlug(channel),
          state:
            "${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-~/.config}/" +
            Product.channels[channel] +
            "}/" +
            productSlug(channel),
          logs: `${"${XDG_CONFIG_HOME:-~/.config}"}/${Product.channels[channel]}/logs`,
          profiles: `${"${XDG_CONFIG_HOME:-~/.config}"}/${Product.channels[channel]}/loginom/runtime`,
          secretStore: "plaintext-private-0600",
        }
      : {
          executor: "resources/loginom/runtime/src/managed-entry.mjs",
          node: `resources/loginom/${staged.node}`,
          chromium: `resources/loginom/${staged.browser}`,
          config: `%APPDATA%/${Product.channels[channel]}`,
          data: `%APPDATA%/${Product.channels[channel]}`,
          cache: `%APPDATA%/${Product.channels[channel]}/Cache`,
          state: `%APPDATA%/${Product.channels[channel]}`,
          logs: `%APPDATA%/${Product.channels[channel]}/logs`,
          profiles: `%APPDATA%/${Product.channels[channel]}/loginom/runtime`,
          secretStore: "electron-safeStorage-dpapi-current-user",
        },
  connection: { schemaVersion: 1, generationProtocol: 1 },
  updater: { feed: Product.updateFeed, channel, previousVersion: channel === "prod" ? "0.4.5" : null },
  signing,
  installation: {
    scope: target === "linux-x64" ? "machine" : "user",
    uninstallPolicy: mac
      ? "Remove the application bundle; user profiles and credentials are retained."
      : target === "linux-x64"
        ? "DEB removes application files and retains user data. AppImage is a portable user-owned file."
        : "NSIS removes application files for the current user and retains application profiles and history.",
    preservesUserData: true,
  },
  validation: {
    commands: [
      {
        cwd: "packages/desktop",
        argv: [
          "bun",
          "test",
          "src/main/loginom",
          "electron-builder.config.test.ts",
          "scripts/release/artifact.test.ts",
        ],
      },
    ],
    reportFiles: mac
      ? ["static-dmg.json", "static-zip.json"]
      : target === "linux-x64"
        ? ["static-deb.json", "static-appimage.json"]
        : ["static-nsis.json"],
  },
  provenance: {
    licensesSha256: await fileHash(join(resources, "THIRD_PARTY_NOTICES.md")),
    migrationManifestSha256: source,
  },
  artifacts,
})
const body = JSON.stringify(manifest, null, 2) + "\n"
await writeFile(args.output, body)
await writeFile(args.output + ".sha256", hash(body) + "\n")
const signingReport = manifest.signing.status === "none" ? manifest.signing.note : `signing: ${manifest.signing.status}`
console.log(`Wrote ${args.output}: ${artifacts.length} hashed artifacts; ${signingReport}`)
if (mac && process.env.GITHUB_STEP_SUMMARY) await Bun.write(process.env.GITHUB_STEP_SUMMARY, signingReport + "\n")

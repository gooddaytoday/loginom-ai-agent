import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { cp, mkdir, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { $ } from "bun"
import { tarEntries } from "./bun-notices"
import { nativeResourceCandidates } from "./native-resource-candidates"
import { buildPhase } from "./build-phase"
import { buildKeychain } from "./build-keychain"
import { ripgrepPinForTarget, stageRipgrep } from "./ripgrep-resource"
import { buildPackageDocs } from "./build-package-docs"
import { collectBuildNotices } from "./collect-build-notices"
import ghosttyNotice from "../licenses/ghostty/source.json"
import release from "../../product/loginom-release.json"
import catalogs from "../../product/loginom-catalogs.json"
import { productHelpDirectory, productSkillsDirectory } from "@loginom-ai-agent/product/skills"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"

export function actionCatalogForPlatform(platform: string) {
  const target =
    platform === "darwin"
      ? "darwin-arm64"
      : platform === "win32"
        ? "win32-x64"
        : platform === "linux"
          ? "linux-x64"
          : undefined
  const selected = target ? catalogs[target] : undefined
  if (!selected) throw new Error("LOGINOM_NATIVE_RESOURCES_UNAVAILABLE")
  return selected
}

// Shared build-time staging; never imported by runtime entrypoints.
export async function stageResources(input: {
  destination: string
  node: string
  browsers: string
  target: { platform: string; arch: string }
  flavor: "desktop" | "cli"
}) {
  const target = `${input.target.platform}-${input.target.arch}`
  if (input.target.platform !== process.platform || input.target.arch !== process.arch)
    throw new Error("LOGINOM_NATIVE_RESOURCES_UNAVAILABLE")
  const pins =
    target === "linux-x64"
      ? {
          chromiumRevision: release.chromiumRevision,
          node: "bin/node",
          browser: `chromium-${release.chromiumRevision}/chrome-linux64/chrome`,
          nodeSha256: release.nodeSha256,
          browserSha256: release.browserSha256,
        }
      : target === "win32-x64"
        ? nativeResourceCandidates["win32-x64"]
        : target === "darwin-arm64"
          ? nativeResourceCandidates["darwin-arm64"]
          : undefined
  if (!pins) throw new Error("LOGINOM_NATIVE_RESOURCES_UNAVAILABLE")
  const actionCatalog = actionCatalogForPlatform(input.target.platform)
  if (pins.chromiumRevision !== release.chromiumRevision) throw Error("LOGINOM_BROWSER_REVISION_MISMATCH")
  if (![input.destination, input.node, input.browsers].every(isAbsolute))
    throw new Error("LOGINOM_ABSOLUTE_PATH_REQUIRED")
  const source = resolve(import.meta.dir, "../../loginom-runtime")
  const docsSource = resolve(import.meta.dir, "../src/package-docs")
  const dashboard = resolve(import.meta.dir, "../../dashboard")
  const hubRoot = resolve(import.meta.dir, "../../loginom-hub-schema/roots/online.json")
  const hubOfflineRoot = resolve(import.meta.dir, "../../loginom-hub-schema/roots/offline.json")
  const destination = resolve(input.destination)
  const node = input.node
  const browsers = input.browsers
  const staging = destination + ".staging"
  const buildPaths = [destination, staging, source, node, browsers, productSkillsDirectory, productHelpDirectory, docsSource, dashboard, hubRoot, hubOfflineRoot]
  for (const paths of [buildPaths, await Promise.all(buildPaths.map(canonicalBuildPath))]) {
    if (
      paths
        .slice(0, 2)
        .some((output) =>
          paths
            .slice(2)
            .some((path) =>
              [relative(output, path), relative(path, output)].some(
                (inside) => !isAbsolute(inside) && inside !== ".." && !inside.startsWith(".." + sep),
              ),
            ),
        )
    )
      throw new Error("LOGINOM_BUILD_OUTPUT_OVERLAP")
  }
  const version = (await $`${node} --version`.text()).trim()
  if (version !== `v${release.nodeVersion}`) throw new Error("LOGINOM_NODE_VERSION_MISMATCH")
  for (const input of [
    { path: node, expected: pins.nodeSha256, text: false },
    { path: join(browsers, pins.browser), expected: pins.browserSha256, text: false },
    { path: join(source, "client/package-lock.json"), expected: release.runtimeLockSha256, text: true },
    { path: resolve(source, "../product/models.json"), expected: release.modelsSha256, text: true },
  ]) {
    const contents = await readFile(input.path)
    if (
      createHash("sha256")
        .update(input.text ? normalizeText(contents) : contents)
        .digest("hex") !== input.expected
    )
      throw new Error("LOGINOM_BUILD_INPUT_HASH_MISMATCH")
  }
  await rm(staging, { recursive: true, force: true })
  await mkdir(join(staging, "bin"), { recursive: true })
  // The catalog owner supplies the public trust anchors for a release.
  for (const [source, name] of [[hubRoot, "root.json"], [hubOfflineRoot, "offline-root.json"]]) {
    if (!await Bun.file(source).exists()) continue
    await mkdir(join(staging, "hub"), { recursive: true })
    await cp(source, join(staging, "hub", name))
  }
  await stageProductSkills(productSkillsDirectory, join(staging, "skills"))
  await cp(productHelpDirectory, join(staging, "help"), { recursive: true, verbatimSymlinks: true })
  const npm = resolve(
    dirname(node),
    process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js",
  )
  await $`${process.execPath} run script/build.ts`.cwd(dashboard)
  const template = join(staging, "dashboard/template")
  // Install the locked kit; never copy a developer's dependencies or build output.
  await cp(join(dashboard, "template"), template, {
    recursive: true,
    filter: (path) => !["node_modules", "dist", ".vite-cache"].includes(relative(join(dashboard, "template"), path).split(sep)[0]!),
  })
  await $`${node} ${npm} ci --ignore-scripts --no-audit --fund=false --workspaces=false`
    .cwd(template)
    .env({ ...process.env, PATH: `${dirname(node)}${delimiter}${process.env.PATH ?? ""}` })
  await rm(join(template, "node_modules/.bin"), { recursive: true, force: true })
  await cp(join(dashboard, "dist/draft.js"), join(staging, "dashboard/draft.js"))
  await cp(join(dashboard, "src/draft/selfcheck.mjs"), join(staging, "dashboard/selfcheck.mjs"))
  await cp(node, join(staging, pins.node))
  // Bundled so the agent's glob/grep never download ripgrep at runtime.
  await stageRipgrep({ resources: staging, pin: ripgrepPinForTarget(target) })
  await cp(browsers, join(staging, "browsers"), {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => !relative(browsers, path).split(sep).includes(".links"),
  })
  await mkdir(join(staging, "runtime/client"), { recursive: true })
  for (const path of ["src", "executor", "examples/memory-plugin-shared/lib", "client/lib"]) {
    await cp(join(source, path), join(staging, "runtime", path), { recursive: true })
  }
  for (const path of [
    "client/package.json",
    "client/package-lock.json",
    "client/.node-version",
    "LICENSE",
    "README_UPSTREAM.md",
  ]) {
    await cp(join(source, path), join(staging, "runtime", path))
  }
  await $`${node} ${npm} ci --ignore-scripts --omit=dev --no-audit --fund=false --workspaces=false`
    .cwd(join(staging, "runtime/client"))
    .env({
      ...process.env,
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
      PATH: `${dirname(node)}${delimiter}${process.env.PATH ?? ""}`,
    })
  for (const [name, version] of [
    ["@playwright/mcp", release.playwrightMcp],
    ["playwright", release.playwright],
    ["playwright-core", release.playwright],
  ]) {
    const installed = await Bun.file(join(staging, "runtime/client/node_modules", name, "package.json")).json()
    if (installed.version !== version) throw new Error("LOGINOM_DEPENDENCY_VERSION_MISMATCH")
  }
  const catalog = await Bun.file(join(staging, "runtime/client/node_modules/playwright-core/browsers.json")).json()
  if (
    !catalog.browsers.some(
      (entry: { name: string; revision: string }) =>
        entry.name === "chromium" && entry.revision === release.chromiumRevision,
    )
  ) {
    throw new Error("LOGINOM_BROWSER_REVISION_MISMATCH")
  }
  const browser = `browsers/${pins.browser}`
  await stat(join(staging, browser))
  if (process.platform === "linux") {
    // Chrome for Testing ships chrome_sandbox, while Chromium's fallback looks for chrome-sandbox.
    // DEB installs these files as root; retain the standard setuid sandbox for kernels without user namespaces.
    // Bun's fs.chmod clears the setuid bit, so the mode has to be applied by /bin/chmod.
    const sandbox = join(dirname(join(staging, browser)), "chrome-sandbox")
    await cp(join(dirname(join(staging, browser)), "chrome_sandbox"), sandbox)
    await setLinuxSandboxMode(sandbox)
  }
  // Desktop's service keeps its Loginom connection with cliCredentials too (B4.13), so both flavors carry the helper.
  if (process.platform === "darwin") await buildKeychain(join(staging, "bin"))
  // stageRipgrep has already created licenses/ripgrep.
  await mkdir(join(staging, "licenses"), { recursive: true })
  await stageCrateNotices({ output: join(staging, "licenses/loginom-ai-agent-pty") })
  const docs = await buildPhase(`${input.flavor}-package-docs`, () =>
    buildPackageDocs(join(staging, "skills/package-docs/scripts")))
  await collectBuildNotices(join(staging, "licenses/package-docs"), [{ root: docs.root, metafile: docs.metafile }])
  await cp(join(productSkillsDirectory, "package-docs/assets/fonts/OFL.txt"), join(staging, "licenses/Golos-OFL.txt"))
  await cp(resolve(source, "../../LICENSE"), join(staging, "licenses/OpenCode-MIT.txt"))
  await cp(
    resolve(dirname(node), process.platform === "win32" ? "LICENSE" : "../LICENSE"),
    join(staging, "licenses/Node.txt"),
  )
  await cp(join(source, "LICENSE"), join(staging, "licenses/Loginom-Dock-AGPL-3.0.txt"))
  await Bun.write(
    join(staging, "THIRD_PARTY_NOTICES.md"),
    `# Third-party notices

  Loginom AI Agent includes code derived from OpenCode (MIT) and Loginom Dock (AGPL-3.0).
  The original copyright/license notices are preserved in licenses/.
  Node.js license and bundled dependency notices are in licenses/Node.txt.
  ripgrep (MIT or Unlicense) is bundled in ripgrep/; its license texts are in licenses/ripgrep/.
  The CLI embeds the terminal service loginom-ai-agent-pty (MIT); its license and those of the Rust crates it is built from are in licenses/loginom-ai-agent-pty/, listed with what they do not cover yet in its inventory.json.
  Package documentation uses Golos Text under the SIL Open Font License (licenses/Golos-OFL.txt).
  Its emitted npm dependency notices are in licenses/package-docs/.
  Playwright, MCP and their dependency license files are included alongside their package sources in runtime/client/node_modules/.
  ${input.flavor === "desktop" ? "Electron notices are included at the application root by electron-builder; the managed Chromium also exposes chrome://credits/." : "The bundled Chromium exposes its notices at chrome://credits/. Linux CLI archives also export them under licenses/chromium/ at the archive root. Browser-side license files remain under browsers/. Electron is not included."}
  The active Dock JavaScript sources are included in runtime/.
  `,
  )
  const files = await buildPhase(`${input.flavor}-resource-inventory`, () => resourceInventory(staging))
  await Bun.write(
    join(staging, "resource-manifest.json"),
    JSON.stringify(
      {
        ...release,
        ...actionCatalog,
        target,
        nodeSha256: pins.nodeSha256,
        browserSha256: pins.browserSha256,
        ...(target !== "linux-x64" ? { platformAcceptance: "pending" } : {}),
        node: pins.node,
        browser,
        files,
      },
      null,
      2,
    ) + "\n",
  )
  await rm(destination, { recursive: true, force: true })
  await buildPhase(`${input.flavor}-resource-publish`, () => rename(staging, destination))
  return { files: files.length, destination }
}

// The CLI that both the CLI artifact and Desktop carry embeds loginom-ai-agent-pty, built from packages/process-daemon
// (B2.7a9, B4.7c). Its notices take the layout and inventory of collectBuildNotices: the service's own license files
// and those of every crate its Cargo.lock pins, read from crate archives that match the lock's checksums. The archives
// come from Cargo's download cache, which building the service fills; one missing there is downloaded from crates.io.
// build.rs also links libghostty-vt from the Ghostty revision pinned next to the lock: its MIT license is pinned in
// licenses/ghostty and must match that revision, so a bumped revision cannot ship the old text.
export async function stageCrateNotices(input: {
  output: string
  lock?: string
  caches?: string[]
  download?: (url: string) => Promise<Uint8Array<ArrayBuffer>>
}) {
  const lock = input.lock ?? resolve(import.meta.dir, "../../process-daemon/Cargo.lock")
  const caches = input.caches ?? (await cargoCaches())
  const locked = Bun.TOML.parse(await Bun.file(lock).text()) as {
    package?: { name: string; version: string; source?: string; checksum?: string }[]
  }
  const packages = []
  for (const [index, pkg] of (locked.package ?? []).entries()) {
    const notices =
      pkg.source === undefined
        ? await localNotices(dirname(lock))
        : await crateNotices(pkg, caches, input.download ?? downloadCrate)
    const directory = String(index + 1).padStart(4, "0")
    const files = []
    const documentation = []
    for (const entry of notices.entries) {
      const path = `${directory}/${entry.path}`
      await Bun.write(join(input.output, path), entry.data)
      const record = {
        path,
        scope: entry.path.includes("/") ? "nested" : "package",
        sha256: createHash("sha256").update(entry.data).digest("hex"),
      }
      if (entry.readme) documentation.push(record)
      else files.push(record)
    }
    packages.push({
      name: pkg.name,
      version: pkg.version,
      license: notices.license,
      checksum: pkg.checksum ?? null,
      files,
      documentation,
    })
  }
  const revisionFile = join(dirname(lock), "ghostty-revision")
  if (await Bun.file(revisionFile).exists()) {
    if ((await Bun.file(revisionFile).text()).trim() !== ghosttyNotice.revision)
      throw new Error("LOGINOM_GHOSTTY_NOTICE_REVISION_MISMATCH")
    const text = await readFile(join(import.meta.dir, "../licenses/ghostty", ghosttyNotice.file))
    if (createHash("sha256").update(text).digest("hex") !== ghosttyNotice.sha256)
      throw new Error("LOGINOM_GHOSTTY_NOTICE_HASH_MISMATCH")
    const path = `${String(packages.length + 1).padStart(4, "0")}/${ghosttyNotice.file}`
    await Bun.write(join(input.output, path), text)
    packages.push({
      name: ghosttyNotice.name,
      version: ghosttyNotice.revision,
      license: ghosttyNotice.license,
      checksum: null,
      files: [{ path, scope: "package", sha256: ghosttyNotice.sha256 }],
      documentation: [],
    })
  }
  const inventory = {
    status: "incomplete",
    scope:
      "Package and nested notices of loginom-ai-agent-pty and of every crate in its Cargo.lock, from crate archives " +
      "matching the lock's checksums, and the license of the pinned Ghostty revision; the lock also pins crates of " +
      "other platforms and of tests",
    exclusions: [
      "The Zig dependencies of Ghostty that its build fetches (build.zig.zon) and links into libghostty-vt",
      "Zig standard library and compiler-rt code linked into libghostty-vt",
      "The Rust standard library",
    ],
    packages,
    missing: packages
      .filter((pkg) => !pkg.files.some((file) => file.scope === "package"))
      .map((pkg) => `${pkg.name}@${pkg.version}`),
  }
  await Bun.write(join(input.output, "inventory.json"), JSON.stringify(inventory, null, 2) + "\n")
  return inventory
}

// The service's own directory holds its build output too, so only its top level is read.
async function localNotices(directory: string) {
  const entries = []
  for (const name of (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()) {
    const kind = noticeKind(name)
    if (kind) entries.push({ path: name, data: await readFile(join(directory, name)), readme: kind === "readme" })
  }
  return { entries, license: cargoLicense(await Bun.file(join(directory, "Cargo.toml")).text()) }
}

async function crateNotices(
  pkg: { name: string; version: string; source?: string; checksum?: string },
  caches: string[],
  download: (url: string) => Promise<Uint8Array<ArrayBuffer>>,
) {
  if (
    pkg.source !== "registry+https://github.com/rust-lang/crates.io-index" ||
    !/^[0-9a-f]{64}$/.test(pkg.checksum ?? "")
  )
    throw new Error(`LOGINOM_CRATE_SOURCE_UNKNOWN: ${pkg.name}`)
  const file = `${pkg.name}-${pkg.version}.crate`
  const cached = (
    await Promise.all(caches.map(async (cache) => ((await Bun.file(join(cache, file)).exists()) ? cache : undefined)))
  ).find((cache) => cache !== undefined)
  const data = cached
    ? await Bun.file(join(cached, file)).bytes()
    : await download(`https://static.crates.io/crates/${pkg.name}/${file}`)
  if (createHash("sha256").update(data).digest("hex") !== pkg.checksum)
    throw new Error(`LOGINOM_CRATE_HASH_MISMATCH: ${file}`)
  const prefix = `${pkg.name}-${pkg.version}/`
  const kept = new Map<string, Uint8Array>()
  for await (const entry of tarEntries(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip")))) {
    if (entry.type === "directory") continue
    if (!entry.path.startsWith(prefix)) throw new Error(`LOGINOM_CRATE_LAYOUT: ${file}`)
    const path = entry.path.slice(prefix.length)
    if (entry.type === "file" && (path === "Cargo.toml" || noticeKind(path))) kept.set(path, entry.data)
  }
  const manifest = kept.get("Cargo.toml")
  return {
    entries: [...kept]
      .filter(([path]) => noticeKind(path))
      .map(([path, data]) => ({ path, data, readme: noticeKind(path) === "readme" }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    license: manifest ? cargoLicense(new TextDecoder().decode(manifest)) : null,
  }
}

// The names collectBuildNotices copies from npm packages, Rust sources aside. A top-level README is documentation: its
// presence alone supplies no license text.
function noticeKind(path: string) {
  const segments = path.split("/")
  const name = segments.at(-1) ?? ""
  if (segments.some((segment) => segment === "node_modules" || segment === ".git")) return undefined
  if (segments.length === 1 && /^readme(?:\.|$)/i.test(name)) return "readme"
  if (/^(license|licence|notice|copying|copyright)/i.test(name) && !/\.(?:[cm]?[jt]sx?|json|map|rs)$/i.test(name))
    return "notice"
  return undefined
}

function cargoLicense(manifest: string) {
  return (Bun.TOML.parse(manifest) as { package?: { license?: string } }).package?.license ?? null
}

async function cargoCaches() {
  const registry = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "registry/cache")
  return (await readdir(registry).catch(() => [])).map((index) => join(registry, index))
}

async function downloadCrate(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`LOGINOM_CRATE_DOWNLOAD_FAILED: ${url}: HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

export function stageProductSkills(source: string, destination: string) {
  return cp(source, destination, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => {
      const name = basename(path)
      return name !== "__pycache__" && name !== ".pytest_cache" && !name.endsWith(".pyc")
    },
  })
}

// Chromium refuses to start unless this helper is mode 4755. Ownership is applied later, at install or package time.
export async function setLinuxSandboxMode(path: string) {
  await new Promise<void>((resolve, reject) => {
    execFile("/bin/chmod", ["4755", path], { timeout: 30_000 }, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
  if (((await stat(path)).mode & 0o7777) !== 0o4755) throw new Error("LOGINOM_SANDBOX_MODE_INVALID")
}

// Catalog compatibility is pinned independently of runtime binaries. Selecting
// the native target never changes the runtime's observed OS or bypasses its gate.
export function catalogForTarget(target: string) {
  if (target === "linux-x64") return actionCatalogForPlatform("linux")
  if (target === "darwin-arm64") return actionCatalogForPlatform("darwin")
  if (target === "win32-x64") return actionCatalogForPlatform("win32")
  throw Error("LOGINOM_NATIVE_RESOURCES_UNAVAILABLE")
}

// Output directories may not exist yet. Resolve their existing ancestor so an
// alias in a parent cannot hide overlap with an input. No directories are created.
async function canonicalBuildPath(path: string): Promise<string> {
  return realpath(path).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error
    return join(await canonicalBuildPath(dirname(path)), basename(path))
  })
}

function normalizeText(contents: Buffer) {
  return Buffer.from(contents.toString("utf8").replaceAll("\r\n", "\n"))
}

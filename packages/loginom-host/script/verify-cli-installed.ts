import assert from "node:assert/strict"
import { Database } from "bun:sqlite"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { lstat, mkdir, readFile, realpath, rm } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { Product, productChannel } from "@loginom-ai-agent/product"
import { cliProfile } from "@loginom-ai-agent/product/cli-profile"
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { Schema } from "effect"
import { verifyCliManifest } from "../src/cli-manifest"

const [candidate, version, expectedChannel, desktop, output, legacyDir] = process.argv.slice(2)
assert.ok(candidate && version && expectedChannel && desktop && output)
const channel = productChannel(expectedChannel)
assert.equal(channel, expectedChannel)
const execute = promisify(execFile)
assert.ok(
  (process.platform === "linux" && process.arch === "x64") ||
    (process.platform === "win32" && process.arch === "x64") ||
    (process.platform === "darwin" && process.arch === "arm64"),
)
const win = process.platform === "win32"
const platform = { platform: process.platform, arch: process.arch }
const suffix = `${process.platform}-${process.arch}.${win ? "zip" : "tar.gz"}`
const executable = Product.cliExecutable + (win ? ".exe" : "")
const archiveName = (release: string) => `${Product.cliExecutable}-${release}-${suffix}`
const desktopResources = resolve(desktop)
await mkdir(resolve(output))
const root = await realpath(resolve(output))
const home = join(root, "home")
const project = join(root, "project")
const windows = process.env.SystemRoot ?? process.env.SYSTEMROOT
assert.ok(!win || windows)
function environment(home: string) {
  return {
    ...Object.fromEntries(
      ["SystemDrive", "WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].map((key) => [
        key,
        process.env[key],
      ]),
    ),
    PATH: process.env.PATH ?? process.env.Path,
    SystemRoot: windows,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "roaming"),
    LOCALAPPDATA: join(home, "local"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_RUNTIME_DIR: join(home, "runtime"),
    TMPDIR: join(home, "tmp"),
    TMP: join(home, "tmp"),
    TEMP: join(home, "tmp"),
    PWD: project,
    LOGINOM_AI_AGENT_TEST_HOME: home,
    LOGINOM_DOCK_HOME: join(home, "dock"),
    LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
    LOGINOM_AI_AGENT_DISABLE_AUTOUPDATE: "1",
    LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
    LOGINOM_AI_AGENT_DISABLE_FILEWATCHER: "1",
    LOGINOM_AI_AGENT_SYSTEM_PROXY: "off",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
    NPM_CONFIG_OFFLINE: "true",
  }
}
const env = environment(home)
const freshHome = join(root, "fresh-home")
const freshEnv = environment(freshHome)
await Promise.all(
  [
    project,
    ...[env, freshEnv].flatMap((value) => [value.TMPDIR, value.XDG_RUNTIME_DIR, value.APPDATA, value.LOCALAPPDATA]),
  ].map((dir) => mkdir(dir, { recursive: true, mode: 0o700 })),
)

const archive = resolve(candidate)
assert.equal(basename(archive), archiveName(version))
const candidateTree = join(root, "candidate")
const archiveSha256 = await extract(archive, candidateTree)
const metadata = await verifyCliManifest(candidateTree, { ...platform, version })
assert.equal(metadata.channel, channel)
assert.equal((await Bun.file(join(candidateTree, "package.json")).json()).version, version)

function wrapper(file: string, args: string[] = []) {
  if (!win) return { args: [file, ...args], env }
  // The paths and arguments below originate from the runner or this fixture. The batch wrapper propagates its exit code.
  assert.ok(windows && [file, ...args].every((arg) => !/["%\r\n]/.test(arg)))
  return {
    args: [
      join(windows, "System32/cmd.exe"),
      "/d",
      "/v:off",
      "/s",
      "/c",
      `"${[file, ...args].map((arg) => `"${arg}"`).join(" ")}"`,
    ],
    env,
  }
}
function installer(action: "install" | "uninstall", tree = candidateTree) {
  return wrapper(join(tree, action + (win ? ".cmd" : ".sh")))
}

const installed = Schema.decodeUnknownSync(Schema.Struct({ destination: Schema.String, launcher: Schema.String }))

const answer = "G12 loopback reply"
const requests: string[] = []
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
    const body = await request.text()
    if (JSON.parse(body).model !== "test-model") return new Response(null, { status: 400 })
    requests.push(body)
    const chunk = (choice: unknown) =>
      `data: ${JSON.stringify({ id: "stub", object: "chat.completion.chunk", created: 0, model: "test-model", choices: [choice] })}\n\n`
    return new Response(
      chunk({ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }) +
        chunk({ index: 0, delta: {}, finish_reason: "stop" }) +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    )
  },
})
const config = JSON.stringify({
  model: "test/test-model",
  formatter: false,
  lsp: false,
  provider: {
    test: {
      npm: "@ai-sdk/openai-compatible",
      options: { apiKey: "fixture", baseURL: `${provider.url.origin}/v1` },
      models: { "test-model": { name: "Test", tool_call: true, limit: { context: 100_000, output: 10_000 } } },
    },
  },
})

const desktopConfig = join(home, "desktop-config")
const desktopConfigFile = join(desktopConfig, "loginom-ai-agent.json")
const desktopDb = join(home, "desktop", Product.database)
const desktopEnv = {
  ...env,
  LOGINOM_AI_AGENT_CONFIG_DIR: desktopConfig,
  LOGINOM_AI_AGENT_DB: desktopDb,
  LOGINOM_AI_AGENT_RESOURCES: join(desktopResources, "loginom"),
  LOGINOM_AI_AGENT_PASSWORD: "g12-fixture",
}
const desktopService = join(desktopResources, executable)
const desktopInfo = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.String,
    pid: Schema.Number,
    capabilities: Schema.Struct({ persistentPty: Schema.Boolean }),
  }),
)
const createdSession = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }))
let stopDesktop: (() => Promise<void>) | undefined
const migrations = []
let freshHashes: { config: string; database: string }
try {
  await mkdir(desktopConfig)
  await mkdir(dirname(desktopDb))
  await Bun.write(desktopConfigFile, config)
  const service = Bun.spawn([desktopService, "serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: project,
    env: desktopEnv,
    stdin: "pipe",
    stdout: "pipe",
    stderr: Bun.file(join(root, "desktop.log")),
  })
  stopDesktop = async () => {
    service.stdin.end()
    const timer = setTimeout(() => service.kill("SIGKILL"), 30_000)
    try {
      assert.equal(await service.exited, 0, "Desktop service shutdown")
    } finally {
      clearTimeout(timer)
    }
  }
  const url = await desktopUrl(service.stdout)
  const info = desktopInfo(await desktopApi(url, "GET", "/api/info"))
  assert.equal(info.version, version)
  assert.equal(info.capabilities.persistentPty, true, "Desktop service has the bundled PTY")
  const desktopSession = createdSession(await desktopApi(url, "POST"))
  const desktopState = await desktopApi(url, "GET")
  const desktopSettings = await Bun.file(desktopConfigFile).text()
  assert.ok(JSON.stringify(desktopState).includes(desktopSession.data.id))

  const legacy = [await seedLegacy("0.4.4"), await seedLegacy("0.4.5")]
  const fresh = cliProfile({ channel, env: freshEnv, home: freshHome })
  const freshConfig = join(fresh.config, "loginom-ai-agent.json")
  const freshDatabase = join(fresh.data, Product.database)
  const { destination, launcher } = installed(JSON.parse(await run("install", installer("install"))))
  const base = win
    ? join(env.LOCALAPPDATA, "Programs", Product.cliExecutable)
    : join(home, ".local/share", Product.cliExecutable)
  const cli = (args: string[], profile?: string, cliEnv = env) => {
    const command = wrapper(launcher, args)
    return {
      ...command,
      env: {
        ...cliEnv,
        LOGINOM_AI_AGENT_CLI_PROFILE: profile,
        LOGINOM_AI_AGENT_CONFIG_DIR: desktopConfig,
        LOGINOM_AI_AGENT_DB: desktopDb,
      },
    }
  }
  const freshCli = (args: string[]) => cli(args, undefined, freshEnv)
  try {
    assert.equal(destination, join(base, `${version}-${channel}`))
    assert.equal(
      launcher,
      win ? join(base, "bin", Product.cliExecutable + ".cmd") : join(home, ".local/bin", executable),
    )
    assert.equal((await run("version", cli(["--version"]))).trim(), `${Product.cliExecutable} v${version}`)
    const zip = join(root, "diagnostics.zip")
    await run("diagnostics", freshCli(["diagnostics", "export", "--no-chat", "--output", zip]))
    await verifyDiagnostics(zip)
    assert.deepEqual(await verifyCliManifest(destination, { ...platform, version }), metadata)
    const manifestFile = join(destination, "cli-manifest.json")
    assert.equal(await hash(manifestFile), await hash(join(candidateTree, "cli-manifest.json")))
    const resources = join(destination, "resources/loginom")
    if (process.platform === "darwin") {
      for (const binary of [join(destination, "bin", executable), join(resources, "bin/loginom-keychain")])
        await run("signature-" + basename(binary), { args: ["/usr/bin/codesign", "--verify", "--strict", binary], env })
    }
    const node = join(resources, "bin", win ? "node.exe" : "node")
    assert.equal((await run("node", { args: [node, "--version"], env })).trim(), `v${metadata.dependencies.node}`)
    const status = JSON.parse(await run("host", freshCli(["loginom", "status", "--format", "json"])))
    assert.equal(status.state, "unconfigured")

    await Bun.write(freshConfig, config)
    await turn("fresh", "G12 fresh profile", freshCli, undefined)
    freshHashes = { config: await hash(freshConfig), database: await hash(freshDatabase) }
    for (const seed of legacy) {
      const { oldVersion, profile, selection, dbPath, before, session, marker, configFile, settings } = seed
      assert.match(await run(`migrate-${oldVersion}`, cli(["migrate"], selection)), /Written: 1 sessions/)
      const backup = join(profile.data, "loginom-ai-agent.v1-backup.db")
      assert.equal(await hash(backup), before)
      assert.match(await run(`repeat-${oldVersion}`, cli(["migrate"], selection)), /Already migrated/)
      for (const restart of [1, 2]) {
        const start = requests.length
        await turn(`restart-${oldVersion}-${restart}`, `G12 restart ${restart}`, cli, selection, ["--session", session])
        assert.ok(
          requests.slice(start).some((body) => body.includes(marker)),
          "migrated history reached the local model",
        )
      }
      assert.equal(await Bun.file(configFile).text(), settings)
      await assert.rejects(lstat(join(profile.root, ".writer")), { code: "ENOENT" })
      migrations.push({ ...seed, backup, after: await hash(dbPath) })
    }
    await verifyBrowser(resources, node)
    assert.deepEqual(await desktopApi(url, "GET"), desktopState)
  } finally {
    if (process.platform === "darwin") {
      const probe = Bun.spawnSync(["/usr/sbin/lsof", "-nP", "+D", await realpath(destination)], {
        cwd: project,
        env: {},
        timeout: 30_000,
        stdout: "pipe",
        stderr: "pipe",
      })
      const evidence = `lsof before uninstall (exit ${probe.exitCode}):
${probe.stdout.toString()}${probe.stderr.toString()}`
      await Bun.write(join(root, "lsof-before-uninstall.log"), evidence)
      console.error(evidence)
    }
    await run("uninstall", installer("uninstall"))
  }
  for (const file of [destination, launcher, join(base, "current.json"), join(base, ".install-lock")])
    await assert.rejects(lstat(file), { code: "ENOENT" }, file)
  assert.equal(await hash(freshConfig), freshHashes.config)
  assert.equal(await hash(freshDatabase), freshHashes.database)
  for (const migration of migrations) {
    assert.equal(await hash(migration.backup), migration.before)
    assert.equal(await Bun.file(migration.configFile).text(), migration.settings)
    assert.equal(await hash(migration.dbPath), migration.after)
  }
  assert.deepEqual(await desktopApi(url, "GET"), desktopState)
  assert.deepEqual(desktopInfo(await desktopApi(url, "GET", "/api/info")), info)
  assert.equal(await Bun.file(desktopConfigFile).text(), desktopSettings)
  console.log(
    JSON.stringify({
      version,
      channel,
      ...platform,
      archiveSha256,
      sourceCommit: metadata.sourceCommit,
      sourceDirty: metadata.sourceDirty,
      migrations: migrations.map(({ oldVersion, oldHash, session, selection }) => ({
        oldVersion,
        oldHash,
        session,
        defaultProfile: selection === undefined,
      })),
      modelRequests: requests.length,
      coldStartsPerMigration: 2,
      desktopServiceAvailableAfterUninstall: true,
      uninstalled: true,
    }),
  )
} finally {
  try {
    await stopDesktop?.()
  } finally {
    await provider.stop(true)
  }
}

async function seedLegacy(oldVersion: "0.4.4" | "0.4.5") {
  const file = archiveName(oldVersion)
  const downloads = legacyDir ? resolve(legacyDir) : join(root, "downloads")
  if (!legacyDir) {
    await mkdir(downloads, { recursive: true })
    await run(`download-${oldVersion}`, {
      args: [
        "gh",
        "release",
        "download",
        `v${oldVersion}`,
        "--repo",
        "gooddaytoday/loginom-ai-agent",
        "--pattern",
        file,
        "--pattern",
        file + ".sha256",
        "--dir",
        downloads,
      ],
      env: process.env,
    })
  }
  const old = join(root, `archive-${oldVersion}`)
  const oldHash = await extract(join(downloads, file), old)
  try {
    const selection = oldVersion === "0.4.5" ? undefined : join(home, `profile-${oldVersion}`)
    const profile = cliProfile({ channel, env, home, root: selection })
    const installation =
      selection === undefined
        ? installed(JSON.parse(await run(`install-${oldVersion}`, installer("install", old))))
        : undefined
    const dbPath = join(profile.data, Product.database)
    const configFile = join(profile.config, "loginom-ai-agent.json")
    const marker = `G12 original session ${oldVersion}`
    let settings: string
    let before: string
    let session: string
    try {
      const legacy = (args: string[]) => ({
        ...wrapper(installation?.launcher ?? join(old, "bin", executable), args),
        env: { ...env, LOGINOM_AI_AGENT_CHANNEL: channel, LOGINOM_AI_AGENT_CLI_PROFILE: selection },
      })
      assert.equal((await run(`old-version-${oldVersion}`, legacy(["--version"]))).trim(), oldVersion)
      await run(`old-init-${oldVersion}`, legacy(["loginom", "status", "--format", "json"]))
      await Bun.write(configFile, config)
      await turn(`legacy-${oldVersion}`, marker, legacy, selection)
      settings = await Bun.file(configFile).text()
      using db = new Database(dbPath, { readonly: true })
      const id = db.query<{ id: string }, []>("SELECT id FROM session WHERE parent_id IS NULL").get()?.id
      assert.ok(id && /^ses_[a-zA-Z0-9]+$/.test(id), "0.4 session ID")
      session = id
      before = await hash(dbPath)
    } finally {
      if (installation) await run(`uninstall-${oldVersion}`, installer("uninstall", old))
    }
    if (installation) {
      await assert.rejects(lstat(installation.destination), { code: "ENOENT" })
      await assert.rejects(lstat(installation.launcher), { code: "ENOENT" })
      assert.equal(await hash(dbPath), before)
      assert.equal(await Bun.file(configFile).text(), settings)
    }
    return { oldVersion, oldHash, profile, selection, dbPath, configFile, before, settings, session, marker }
  } finally {
    await rm(old, { recursive: true, force: true })
  }
}

async function run(label: string, command: { args: string[]; env: NodeJS.ProcessEnv }) {
  const [file, ...args] = command.args
  assert.ok(file)
  const child = execute(file, args, {
    cwd: project,
    env: command.env,
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsVerbatimArguments: win && basename(file).toLowerCase() === "cmd.exe",
  })
  child.child.stdin?.end()
  const { stdout, stderr } = await child.catch(async (error) => {
    await Bun.write(join(root, label + ".log"), (error.stdout ?? "") + (error.stderr ?? ""))
    throw Error(`${label} exited ${error.code ?? error.signal}: ${(error.stderr ?? "").slice(-2000)}`)
  })
  await Bun.write(join(root, label + ".log"), stdout + stderr)
  return stdout
}

async function hash(file: string) {
  const digest = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(file).stream()) digest.update(chunk)
  return digest.digest("hex")
}

async function extract(file: string, destination: string) {
  const sha256 = await hash(file)
  const check = (await readFile(file + ".sha256", "utf8")).trim().split(/\s+/)
  assert.deepEqual(check, [sha256, basename(file)], "CLI archive checksum and filename")
  await mkdir(destination)
  const tar = windows && win ? join(windows, "System32/tar.exe") : "/usr/bin/tar"
  await run("extract-" + basename(file), { args: [tar, win ? "-xf" : "-xpf", file, "-C", destination], env })
  return sha256
}

async function turn(
  label: string,
  prompt: string,
  command: (args: string[], profile?: string) => { args: string[]; env: NodeJS.ProcessEnv },
  profile: string | undefined,
  options: string[] = [],
) {
  const start = requests.length
  const stdout = await run(
    label,
    command(["run", "--format", "json", "--model", "test/test-model", ...options, "--", prompt], profile),
  )
  assert.ok(stdout.includes(answer), label)
  assert.ok(
    requests.slice(start).some((body) => body.includes(prompt)),
    "the local model received the prompt",
  )
}

async function desktopUrl(stdout: ReadableStream<Uint8Array>) {
  const reader = stdout.getReader()
  const timeout = setTimeout(() => void reader.cancel(), 90_000)
  const decoder = new TextDecoder()
  let text = ""
  try {
    while (!text.includes("\n")) {
      const next = await reader.read()
      if (next.done) throw Error(`Desktop service did not report its address: ${text}`)
      text += decoder.decode(next.value, { stream: true })
    }
    const { url } = JSON.parse(text.slice(0, text.indexOf("\n")))
    assert.equal(new URL(url).hostname, "127.0.0.1")
    return url
  } finally {
    clearTimeout(timeout)
    reader.releaseLock()
  }
}

async function desktopApi(url: string, method: "POST" | "GET", route = "/api/session") {
  const response = await fetch(new URL(route, url), {
    method,
    headers: {
      authorization: `Basic ${btoa("loginom-ai-agent:g12-fixture")}`,
      "x-opencode-directory": encodeURIComponent(project),
      "content-type": "application/json",
    },
    body: method === "POST" ? JSON.stringify({ location: { directory: project } }) : undefined,
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw Error(`Desktop ${method} ${route}: ${response.status} ${await response.text()}`)
  return response.json()
}

async function verifyDiagnostics(file: string) {
  const zip = new ZipReader(new Uint8ArrayReader(await Bun.file(file).bytes()))
  try {
    const manifest = (await zip.getEntries()).find((entry) => entry.filename === "manifest.json" && !entry.directory)
    assert.ok(manifest && typeof manifest.getData === "function")
    const value = JSON.parse(await manifest.getData(new TextWriter()))
    assert.equal(value.version, version)
    assert.equal(value.channel, channel)
  } finally {
    await zip.close()
  }
}

async function verifyBrowser(resources: string, node: string) {
  // Resolve and launch Chromium using the installed Node and the installed runtime's resource verifier.
  await run("browser", {
    args: [
      node,
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { createRequire } from "node:module"
    import { join } from "node:path"
    import { pathToFileURL } from "node:url"
    const resources = process.argv[1]
    const require = createRequire(join(resources, "runtime/client/package.json"))
    const { chromium } = require("playwright-core")
    const { verifyResources } = await import(pathToFileURL(join(resources, "runtime/src/resources.mjs")).href)
    const { browserPath } = await verifyResources(resources)
    const browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      chromiumSandbox: true,
      // On macOS, usernoted can keep the Alerts helper's resources mapped after browser.close().
      args: process.platform === "darwin" ? ["--disable-features=SystemNotifications"] : [],
    })
    try {
      const page = await browser.newPage()
      await page.setContent("<title>G12 installed Chromium</title>")
      assert.equal(await page.title(), "G12 installed Chromium")
    } finally {
      await browser.close()
    }
  `,
      resources,
    ],
    env,
  })
}

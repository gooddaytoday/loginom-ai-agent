import { afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { Product } from "@loginom-ai-agent/product"
import type { Cleanup, MainContext } from "@opencode/plugin/gui/main"
import { wslSetupCommand } from "./loginom-gui/wsl-path"
import type { Wsl, WslServersState } from "./wsl/contract"
import { DesktopNetwork } from "./desktop-network"
import setup from "./wsl-main"

const environment = { ...process.env }

const path = process.env.PATH

const cleanups: Cleanup[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  Object.keys(process.env)
    .filter((name) => !(name in environment))
    .forEach((name) => delete process.env[name])
  Object.assign(process.env, environment)
})

test("main starts a server saved by the new client and keeps a migrated 0.4 server stopped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wsl-main-"))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const calls = join(dir, "calls")

  // Every program the WSL runtime starts, as a stand-in that only records that it ran.
  await Promise.all(
    ["wsl", "wsl.exe", "powershell.exe"].map(async (name) => {
      await writeFile(join(dir, name), `#!/bin/sh\nprintf '%s %s %s %s\\n' "${name}" "$1" "$2" "$3" >> "${calls}"\n`)
      await chmod(join(dir, name), 0o755)
    }),
  )
  process.env.PATH = `${dir}${delimiter}${path}`

  const ubuntu = { id: "wsl:Ubuntu", distro: "Ubuntu" }
  const debian = { id: "wsl:Debian", distro: "Debian", autostart: true }
  const saved = { servers: [ubuntu, debian] }
  const settings = new Map([["wslServers", saved]])
  const writes: (typeof saved)[] = []
  const states: (() => WslServersState)[] = []
  const teardown: Cleanup[] = []

  const ctx = {
    cli: { version: "2.3.0" },
    app: { packaged: true, version: "2.3.0" },
    log: { write: () => undefined },
    t: (key: string) => key,
    storage: {
      store: (_key: string, options: { initial: typeof saved; from?: { settings: string } }) => ({
        get value() {
          return (options.from && settings.get(options.from.settings)) ?? options.initial
        },
        set: (value: typeof saved) => writes.push(value),
      }),
    },
    provide: (_token: typeof Wsl, impl: { state: () => WslServersState }) => {
      states.push(impl.state)

      return { changed: () => undefined }
    },
    onCleanup: (fn: Cleanup) => teardown.unshift(fn),
  }

  // SAFETY: the WSL main entry reads only `cli.version`, `app.packaged`, `log.write`, `t`, `storage.store`, `provide`
  // and `onCleanup`, which this stand-in implements; the store and the Ipc are its own.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  await setup(ctx as unknown as MainContext)
  cleanups.push(async () => {
    await Promise.all(teardown.map((cleanup) => cleanup()))
  })

  const state = states[0]!
  expect(state().servers).toEqual([
    { config: ubuntu, runtime: { kind: "stopped" } },
    { config: debian, runtime: { kind: "starting" } },
  ])

  // The WSL stand-in reports no installed CLI, so the attempted automatic start ends without running a server.
  const deadline = Date.now() + 1_000

  while (state().servers[1]?.runtime.kind === "starting" && Date.now() < deadline) await Bun.sleep(10)
  expect(state().servers[1]?.runtime.kind).toBe("failed")
  expect(state().servers[0]?.runtime.kind).toBe("stopped")
  const invoked = (await readFile(calls, "utf8")).trim().split("\n")
  expect(invoked.every((line) => line === "wsl -d Debian --exec")).toBe(true)
  expect(writes).toEqual([])
  expect(settings.get("wslServers")).toBe(saved)
})

test("the closed contour starts no WSL program for a saved or a new server", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wsl-closed-"))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const calls = join(dir, "calls")
  await Promise.all(
    ["wsl", "wsl.exe", "powershell.exe"].map((name) =>
      writeFile(join(dir, name), `#!/bin/sh\necho "${name}" >> "${calls}"\n`, { mode: 0o755 }),
    ),
  )
  process.env.PATH = `${dir}${delimiter}${path}`

  const network = await DesktopNetwork.start(async () => ({
    mode: "closed",
    allowed: [],
    managed: true,
    policy: { state: "absent", file: "" },
  }))

  DesktopNetwork.install(network)
  cleanups.push(() => {
    network.stop()
    DesktopNetwork.install(undefined)
  })
  const teardown: Cleanup[] = []
  const provided: { addServer(input: { distro: string }): Promise<unknown>; startServer(input: { id: string }): Promise<unknown> }[] = []

  const ctx = {
    cli: { version: "2.3.0" },
    app: { packaged: true, version: "2.3.0" },
    log: { write: () => undefined },
    t: (key: string) => key,
    storage: {
      store: () => ({ value: { servers: [{ id: "wsl:Debian", distro: "Debian", autostart: true }] }, set: () => undefined }),
    },
    provide: (_token: typeof Wsl, impl: (typeof provided)[number]) => {
      provided.push(impl)

      return { changed: () => undefined }
    },
    onCleanup: (fn: Cleanup) => teardown.unshift(fn),
  }

  // SAFETY: the same members of the context as in the test above.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  await setup(ctx as unknown as MainContext)
  cleanups.push(async () => {
    await Promise.all(teardown.map((cleanup) => cleanup()))
  })
  await expect(provided[0]!.startServer({ id: "wsl:Debian" })).rejects.toThrow("error.networkClosed")
  await expect(provided[0]!.addServer({ distro: "Ubuntu" })).rejects.toThrow("error.networkClosed")
  await Bun.sleep(100)
  expect(await Bun.file(calls).exists()).toBe(false)
})

test.skipIf(process.platform !== "linux")(
  "the copied setup command configures the profile that Desktop's WSL server reads",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "wsl-profile-"))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const home = join(dir, "home")
    const bin = join(home, ".local/share/loginom-ai-agent-wsl/current/bin")
    const script = join(dir, "cli.ts")
    const served = join(dir, "served-profile")
    const profileModule = Bun.resolveSync("@loginom-ai-agent/product/cli-profile", import.meta.dir)

    // The distro shell runs locally. The CLI resolves its profile as `CliProfile.apply` does: `serve` records it and
    // answers health checks, `loginom setup` prints it.
    await mkdir(bin, { recursive: true })
    await writeFile(join(dir, "wsl"), '#!/bin/sh\nshift 3\nexec "$@"\n', { mode: 0o755 })
    await writeFile(
      join(bin, Product.cliExecutable),
      `#!/bin/sh\nif [ "$1" = --version ]; then echo 2.3.0; exit; fi\nexec "${process.execPath}" "${script}" "$@"\n`,
      { mode: 0o755 },
    )
    await writeFile(
      script,
      `
      import { cliProfile } from ${JSON.stringify(profileModule)}
      const root = cliProfile({ channel: "dev", root: process.env.LOGINOM_AI_AGENT_CLI_PROFILE }).root
      if (!process.argv.includes("serve")) console.log(root)
      else {
        await Bun.write(${JSON.stringify(served)}, root)
        process.on("SIGTERM", () => process.exit(0))
        Bun.serve({
          hostname: "127.0.0.1",
          port: Number(process.argv[process.argv.indexOf("--port") + 1]),
          fetch: (request) => new Response(request.method === "OPTIONS" ? null : "ready", {
            headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization" },
          }),
        })
      }
    `,
    )

    // Both environments point the CLI elsewhere: the server's through variables wsl.exe passes in, the terminal's
    // through what the user exports there.
    Object.assign(process.env, {
      PATH: `${dir}${delimiter}${path}`,
      HOME: home,
      XDG_CONFIG_HOME: join(dir, "imported-config"),
      LOGINOM_AI_AGENT_CLI_PROFILE: join(dir, "imported-profile"),
    })

    const states: (() => WslServersState)[] = []
    const teardown: Cleanup[] = []
    const saved = { servers: [{ id: "wsl:Ubuntu", distro: "Ubuntu", autostart: true }] }

    const ctx = {
      app: { packaged: true, version: "2.3.0" },
      log: { write: () => undefined },
      t: (key: string) => key,
      storage: { store: () => ({ value: saved, set: () => undefined }) },
      provide: (_token: typeof Wsl, impl: { state: () => WslServersState }) => {
        states.push(impl.state)

        return { changed: () => undefined }
      },
      onCleanup: (fn: Cleanup) => teardown.unshift(fn),
    }

    // SAFETY: as above, the stand-in implements what the WSL main entry reads until a server is up.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
    const contour = { closed: false }

    const network = await DesktopNetwork.start(async () => ({
      mode: contour.closed ? "closed" : "online",
      allowed: [],
      managed: true,
      policy: { state: "absent", file: "" },
    }))

    DesktopNetwork.install(network)
    cleanups.push(() => {
      network.stop()
      DesktopNetwork.install(undefined)
    })
    await setup(ctx as unknown as MainContext)
    cleanups.unshift(async () => {
      await Promise.all(teardown.map((cleanup) => cleanup()))
    })

    const state = states[0]!
    const deadline = Date.now() + 15_000

    while (state().servers[0]?.runtime.kind === "starting" && Date.now() < deadline) await Bun.sleep(20)
    expect(state().servers[0]?.runtime.kind).toBe("ready")

    const terminal = spawnSync("bash", ["-c", wslSetupCommand], {
      encoding: "utf8",
      env: {
        PATH: path,
        HOME: home,
        XDG_CONFIG_HOME: join(dir, "terminal-config"),
        LOGINOM_AI_AGENT_CLI_PROFILE: join(dir, "terminal-profile"),
      },
    })

    const profile = join(home, ".config", Product.channels.dev, "cli", "profiles", "default")
    expect(terminal.status).toBe(0)
    expect(terminal.stdout.trim()).toBe(profile)
    expect(await readFile(served, "utf8")).toBe(profile)

    // The contour closes while the server runs: it stops, not only its picture in the window.
    const runtime = state().servers[0]!.runtime

    if (runtime.kind !== "ready") throw new Error("The server stopped by itself")
    contour.closed = true
    await network.refresh()
    const stopped = Date.now() + 10_000

    while (state().servers[0]?.runtime.kind !== "stopped" && Date.now() < stopped) await Bun.sleep(20)
    expect(state().servers[0]?.runtime.kind).toBe("stopped")

    // The state turns when the stop begins; the process answers until it has exited.
    const answers = () => fetch(runtime.url).then(() => true, () => false)

    while ((await answers()) && Date.now() < stopped) await Bun.sleep(20)
    expect(await answers()).toBe(false)
  },
  20_000,
)

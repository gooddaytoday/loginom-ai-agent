import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createWslRuntime, shellEscape } from "./runtime"
import { wslRowView } from "./row-view"
import { createWslServersController } from "./servers"
import { spawnWslSidecar } from "./sidecar"

// Runs the distro shell locally. The launcher exits only when that shell exits. The CLI holds `.writer` while it
// serves and takes it over from a dead owner, as `CliProfile.take` does; `onTerm` is its SIGTERM handler, and
// `release()` frees the profile and exits.
async function wslFixture(input: { onTerm: string; healthy?: boolean; stopTimeoutMs?: number }) {
  const dir = await mkdtemp(join(tmpdir(), "wsl-stop-"))
  const path = process.env.PATH
  const writer = join(dir, ".writer")
  const pids = join(dir, "pids")
  const log = join(dir, "log")
  const cliScript = join(dir, "serve.ts")
  const cli = join(dir, "loginom-ai-agent-cli")
  const t = (key: string) => key
  const runtime = createWslRuntime(t, { discover: () => `printf '%s\\n' ${shellEscape(cli)}` })
  const config = { id: "wsl:Ubuntu", distro: "Ubuntu", autostart: true }
  const installs: string[] = []

  const controller = createWslServersController({
    cli: { version: "2.3.0" },
    runtime,
    t,
    log: () => undefined,
    installCli: async (distro) => void installs.push(distro),
    readServers: () => [config],
    writeServers: () => {
      throw Error("Stopping should keep the server configuration")
    },
    spawnSidecar: (distro, signal) =>
      spawnWslSidecar(distro, { runtime, t, packaged: true, signal, stopTimeoutMs: input.stopTimeoutMs }),
  })

  await writeFile(join(dir, "wsl"), '#!/bin/sh\nshift 3\nexec "$@"\n', { mode: 0o755 })
  await writeFile(
    cli,
    `#!/bin/sh
if [ "$1" = --version ]; then printf '2.3.0\\n'; exit; fi
exec ${shellEscape(process.execPath)} ${shellEscape(cliScript)} "$@"
`,
    { mode: 0o755 },
  )
  await writeFile(
    cliScript,
    `
    import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
    const writer = ${JSON.stringify(writer)}
    const alive = (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    if (existsSync(writer) && !alive(Number(readFileSync(writer + "/owner", "utf8")))) rmSync(writer, { recursive: true })
    mkdirSync(writer)
    writeFileSync(writer + "/owner", String(process.pid))
    appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n")
    const note = (line) => appendFileSync(${JSON.stringify(log)}, line + "\\n")
    const release = () => {
      rmSync(writer, { recursive: true })
      process.exit(0)
    }
    process.on("SIGTERM", () => {
      ${input.onTerm}
    })
    const port = Number(process.argv[process.argv.indexOf("--port") + 1])
    if (${input.healthy ?? true})
      Bun.serve({
        hostname: "127.0.0.1",
        port,
        fetch: (request) => new Response(request.method === "OPTIONS" ? null : "ready", {
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-headers": "authorization",
          },
        }),
      })
    else setInterval(() => undefined, 1000)
  `,
  )
  process.env.PATH = dir + delimiter + path

  const started = () =>
    existsSync(pids)
      ? readFileSync(pids, "utf8")
          .split("\n")
          .map(Number)
          .filter((pid) => pid > 0)
      : []

  return {
    dir,
    cli,
    config,
    controller,
    writer,
    log,
    installs,
    pid: () => started().at(-1) ?? 0,
    alive,
    async [Symbol.asyncDispose]() {
      await controller.stopServers()
      started().forEach((pid) => alive(pid) && process.kill(pid, "SIGKILL"))
      process.env.PATH = path
      await rm(dir, { recursive: true, force: true })
    },
  }
}

// Never signals pid 0, which would mean this test's own process group.
function alive(pid: number) {
  if (pid <= 0) return false

  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

test.skipIf(process.platform !== "linux")(
  "stopping from Desktop releases the profile and keeps a restartable server",
  async () => {
    await using fixture = await wslFixture({ onTerm: "setTimeout(release, 100)" })
    const controller = fixture.controller
    const config = fixture.config

    await controller.startServer(config.id)
    expect(controller.getState().servers[0]?.runtime.kind).toBe("ready")
    expect(existsSync(fixture.writer)).toBe(true)

    const stopping = controller.stopServer(config.id)
    expect(controller.getState().distroJobs.Ubuntu).toBe("stopping")
    await expect(controller.startServer(config.id)).rejects.toThrow("error.busy")
    await stopping

    expect(existsSync(fixture.writer)).toBe(false)
    expect(controller.getState().servers).toEqual([{ config, runtime: { kind: "stopped" } }])

    await controller.startServer(config.id)
    expect(controller.getState().servers[0]?.runtime.kind).toBe("ready")
    expect(existsSync(fixture.writer)).toBe(true)
  },
  20_000,
)

test.skipIf(process.platform !== "linux")(
  "a server stuck in teardown fails the stop, reinstall and removal visibly and is killed on a retry",
  async () => {
    // The CLI's SIGTERM handler is JavaScript, so a blocked event loop ignores every further SIGTERM as well.
    await using fixture = await wslFixture({ onTerm: "while (true) {}", stopTimeoutMs: 500 })
    const controller = fixture.controller
    const config = fixture.config

    // The server keeps running and keeps the profile: the row offers to stop again, never the setup command.
    const stuck = async (request: Promise<unknown>) => {
      await expect(request).rejects.toThrow("error.stopTimeout")
      expect(controller.getState().distroJobs).toEqual({})
      expect(controller.getState().servers).toEqual([{ config, runtime: expect.objectContaining({ kind: "ready" }) }])
      expect(wslRowView(controller.getState(), "Ubuntu")).toMatchObject({ canStop: true, setupReady: false })
      expect(fixture.alive(fixture.pid())).toBe(true)
    }

    // The retry kills it. Its `.writer` stays with a dead owner, which the next CLI takes over.
    const retried = async () => {
      await controller.stopServer(config.id)
      expect(fixture.alive(fixture.pid())).toBe(false)
      expect(controller.getState().servers).toEqual([{ config, runtime: { kind: "stopped" } }])
      expect(wslRowView(controller.getState(), "Ubuntu")).toMatchObject({ canStop: false, setupReady: true })
    }

    await controller.startServer(config.id)
    await stuck(controller.stopServer(config.id))
    await retried()

    await controller.startServer(config.id)
    expect(controller.getState().servers[0]?.runtime.kind).toBe("ready")
    await stuck(controller.installOpencode(config.distro))
    expect(fixture.installs).toEqual([])
    await retried()

    await controller.startServer(config.id)
    await stuck(controller.removeServer(config.id))
    await retried()
  },
  20_000,
)

test.skipIf(process.platform !== "linux")(
  "a stop during start reports the server stopped only once it has exited",
  async () => {
    await using fixture = await wslFixture({ onTerm: "", healthy: false, stopTimeoutMs: 500 })
    const controller = fixture.controller
    const config = fixture.config
    const unlocked: boolean[] = []

    const starting = controller.startServer(config.id)

    while (!fixture.pid()) await Bun.sleep(20)

    // Every time the row offers the setup command, the server must be gone.
    const unsubscribe = controller.subscribe(() => {
      if (wslRowView(controller.getState(), "Ubuntu").setupReady) unlocked.push(fixture.alive(fixture.pid()))
    })

    await controller.stopServer(config.id)
    await starting
    unsubscribe()

    expect(fixture.alive(fixture.pid())).toBe(false)
    expect(controller.getState().servers).toEqual([{ config, runtime: { kind: "stopped" } }])
    expect(unlocked.length).toBeGreaterThan(0)
    expect(unlocked).not.toContain(true)
  },
  20_000,
)

test.skipIf(process.platform !== "linux")(
  "a Desktop that exits during the stop leaves the server one SIGTERM and its whole teardown",
  async () => {
    await using fixture = await wslFixture({
      // As the standalone CLI: a second signal during teardown exits at once, without finishing it.
      onTerm: `
        note(globalThis.signalled ? "SIGTERM again" : "SIGTERM")
        if (globalThis.signalled) process.exit(1)
        globalThis.signalled = true
        setTimeout(() => {
          note("teardown done")
          release()
        }, 1000)
      `,
    })

    const driver = join(fixture.dir, "desktop.ts")

    // Desktop's finalizers wait at most 3 s before the app exits; its exit closes the launcher's stdin.
    await writeFile(
      driver,
      `
      import { createWslRuntime, shellEscape } from ${JSON.stringify(join(import.meta.dir, "runtime"))}
      import { spawnWslSidecar } from ${JSON.stringify(join(import.meta.dir, "sidecar"))}
      const t = (key) => key
      const runtime = createWslRuntime(t, { discover: () => "printf '%s\\\\n' " + shellEscape(${JSON.stringify(fixture.cli)}) })
      const sidecar = await spawnWslSidecar("Ubuntu", { runtime, t, packaged: true, signal: new AbortController().signal })
      void sidecar.stop()
      setTimeout(() => process.exit(0), 200)
    `,
    )

    const desktop = Bun.spawn([process.execPath, driver], { env: process.env, stdout: "ignore", stderr: "inherit" })
    expect(await desktop.exited).toBe(0)
    const deadline = Date.now() + 10_000

    while (fixture.alive(fixture.pid()) && Date.now() < deadline) await Bun.sleep(50)
    expect(fixture.alive(fixture.pid())).toBe(false)
    expect(await readFile(fixture.log, "utf8")).toBe("SIGTERM\nteardown done\n")
  },
  20_000,
)

test("the server's environment accepts only variable names to unset", async () => {
  const runtime = createWslRuntime((key) => key)

  await expect(
    spawnWslSidecar("Ubuntu", {
      runtime,
      t: (key) => key,
      packaged: true,
      signal: new AbortController().signal,
      unset: ["XDG_CONFIG_HOME", "PATH; rm -rf ~"],
    }),
  ).rejects.toThrow("unset")
})

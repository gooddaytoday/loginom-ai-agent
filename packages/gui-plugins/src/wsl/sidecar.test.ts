import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createWslRuntime, shellEscape } from "./runtime"
import { wslRowView } from "./row-view"
import { createWslServersController } from "./servers"
import { spawnWslSidecar } from "./sidecar"

// Runs the distro shell locally. The launcher exits only when that shell exits. The CLI holds `.writer` while it
// serves and takes `terms` SIGTERMs to exit, as the standalone CLI exits at once on a second signal during teardown.
async function wslFixture(terms: number, stopTimeoutMs?: number) {
  const dir = await mkdtemp(join(tmpdir(), "wsl-stop-"))
  const path = process.env.PATH
  const writer = join(dir, ".writer")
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
    spawnSidecar: (distro, signal) => spawnWslSidecar(distro, { runtime, t, packaged: true, signal, stopTimeoutMs }),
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
    import { mkdirSync, rmdirSync } from "node:fs"
    const writer = ${JSON.stringify(writer)}
    mkdirSync(writer)
    let terms = 0
    process.on("SIGTERM", () => {
      if (++terms < ${terms}) return
      setTimeout(() => {
        rmdirSync(writer)
        process.exit(0)
      }, 100)
    })
    const port = Number(process.argv[process.argv.indexOf("--port") + 1])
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
  `,
  )
  process.env.PATH = dir + delimiter + path

  return {
    config,
    controller,
    writer,
    installs,
    async [Symbol.asyncDispose]() {
      await controller.stopServers()
      process.env.PATH = path
      await rm(dir, { recursive: true, force: true })
    },
  }
}

test.skipIf(process.platform !== "linux")(
  "stopping from Desktop releases the profile and keeps a restartable server",
  async () => {
    await using fixture = await wslFixture(1)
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
  "a server that outlives the stop budget fails the stop, reinstall and removal visibly and stops on a retry",
  async () => {
    await using fixture = await wslFixture(2, 500)
    const controller = fixture.controller
    const config = fixture.config

    // The server keeps running and keeps the profile: the row offers to stop again, never the setup command.
    const stuck = async (request: Promise<unknown>) => {
      await expect(request).rejects.toThrow("error.stopTimeout")
      expect(controller.getState().distroJobs).toEqual({})
      expect(controller.getState().servers).toEqual([{ config, runtime: expect.objectContaining({ kind: "ready" }) }])
      expect(wslRowView(controller.getState(), "Ubuntu")).toMatchObject({ canStop: true, setupReady: false })
      expect(existsSync(fixture.writer)).toBe(true)
    }

    const retried = async () => {
      await controller.stopServer(config.id)
      expect(controller.getState().servers).toEqual([{ config, runtime: { kind: "stopped" } }])
      expect(wslRowView(controller.getState(), "Ubuntu")).toMatchObject({ canStop: false, setupReady: true })
      expect(existsSync(fixture.writer)).toBe(false)
    }

    await controller.startServer(config.id)
    await stuck(controller.stopServer(config.id))
    await retried()

    await controller.startServer(config.id)
    await stuck(controller.installOpencode(config.distro))
    expect(fixture.installs).toEqual([])
    await retried()

    await controller.startServer(config.id)
    await stuck(controller.removeServer(config.id))
    await retried()
  },
  20_000,
)

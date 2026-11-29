import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createWslRuntime, shellEscape } from "./runtime"
import { createWslServersController } from "./servers"
import { spawnWslSidecar } from "./sidecar"

test.skipIf(process.platform !== "linux")("stopping from Desktop releases the profile and keeps a restartable server", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wsl-stop-"))
  const path = process.env.PATH
  const writer = join(dir, ".writer")
  const cliScript = join(dir, "serve.ts")
  const cli = join(dir, "loginom-ai-agent-cli")
  const t = (key: string) => key
  const runtime = createWslRuntime(t, { discover: () => `printf '%s\\n' ${shellEscape(cli)}` })
  const config = { id: "wsl:Ubuntu", distro: "Ubuntu", autostart: true }

  const controller = createWslServersController({
    cli: { version: "2.3.0" },
    runtime,
    t,
    log: () => undefined,
    installCli: async () => undefined,
    readServers: () => [config],
    writeServers: () => {
      throw Error("Stopping should keep the server configuration")
    },
    spawnSidecar: (distro, signal) => spawnWslSidecar(distro, { runtime, t, packaged: true, signal }),
  })

  try {
    // Run the distro shell locally. The launcher exits only when that shell exits.
    await writeFile(join(dir, "wsl"), '#!/bin/sh\nshift 3\nexec "$@"\n', { mode: 0o755 })
    await writeFile(cli, `#!/bin/sh
if [ "$1" = --version ]; then printf '2.3.0\\n'; exit; fi
exec ${shellEscape(process.execPath)} ${shellEscape(cliScript)} "$@"
`, { mode: 0o755 })
    await writeFile(cliScript, `
      import { mkdirSync, rmdirSync } from "node:fs"
      const writer = ${JSON.stringify(writer)}
      mkdirSync(writer)
      process.on("SIGTERM", () => {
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
    `)
    process.env.PATH = dir + delimiter + path

    await controller.startServer(config.id)
    expect(controller.getState().servers[0]?.runtime.kind).toBe("ready")
    expect(existsSync(writer)).toBe(true)

    const stopping = controller.stopServer(config.id)
    expect(controller.getState().distroJobs.Ubuntu).toBe("stopping")
    await expect(controller.startServer(config.id)).rejects.toThrow("error.busy")
    await stopping

    expect(existsSync(writer)).toBe(false)
    expect(controller.getState().servers).toEqual([{ config, runtime: { kind: "stopped" } }])

    await controller.startServer(config.id)
    expect(controller.getState().servers[0]?.runtime.kind).toBe("ready")
    expect(existsSync(writer)).toBe(true)
  } finally {
    await controller.stopServers()
    process.env.PATH = path
    await rm(dir, { recursive: true, force: true })
  }
}, 20_000)

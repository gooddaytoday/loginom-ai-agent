import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import { isolatedEnv } from "../../../cli/test/fixture/environment"
import { APP_READY_TIMEOUT } from "./waits"

const backend = fileURLToPath(new URL("../../../server/test/fixture/loginom-hub-server.ts", import.meta.url))

const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    rpc: Schema.String,
    hub: Schema.String,
    directory: Schema.String,
  }),
)

export async function withHubCatalog(
  run: (fixture: {
    list: () => Promise<{ output: unknown }>
    publish: (name: "recovered" | "broken" | "foreign" | "rollback") => Promise<void>
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "loginom-hub-browser-"))

  try {
    const tmp = join(root, "tmp")
    await mkdir(tmp)

    const child = spawn("bun", [backend, root, "test/hub"], {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: isolatedEnv(root, {
        LOGINOM_AI_AGENT_CLI_ROOT: undefined,
        USERPROFILE: root,
        APPDATA: join(root, "appdata"),
        LOCALAPPDATA: join(root, "localappdata"),
        XDG_RUNTIME_DIR: root,
        TMPDIR: tmp,
        TMP: tmp,
        TEMP: tmp,
      }),
    })

    const closed = once(child, "close")
    const started = once(child, "message", { signal: AbortSignal.timeout(APP_READY_TIMEOUT) })

    try {
      const fixture = await Promise.race([
        started.then(([message]) => ready(message)),
        closed.then(([code]) => {
          throw new Error(`Hub fixture exited during startup (${code})`)
        }),
      ])

      await run({
        async list() {
          const url = new URL(fixture.rpc)
          url.searchParams.set("location[directory]", fixture.directory)

          const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ input: {} }),
          })

          if (!response.ok) throw new Error(`Hub RPC answered HTTP ${response.status}: ${await response.text()}`)

          return Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Unknown }))(await response.json())
        },
        async publish(name) {
          const response = await fetch(new URL(`fixture/${name}`, fixture.hub), { method: "POST" })

          if (!response.ok) throw new Error(`Hub fixture refused to publish ${name}`)
        },
      })
    } finally {
      child.kill()
      await closed
    }
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}

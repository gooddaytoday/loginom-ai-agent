import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import { isolatedEnv } from "../../../cli/test/fixture/environment"
import type { MockServerConfig } from "./mock-server"
import { APP_READY_TIMEOUT } from "./waits"

const backend = fileURLToPath(new URL("../../../server/test/fixture/loginom-hub-server.ts", import.meta.url))

const ready = Schema.decodeUnknownSync(
  Schema.Struct({
    rpc: Schema.String,
    hub: Schema.String,
    directory: Schema.String,
    otherDirectory: Schema.String,
  }),
)

const rpcBody = Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Json }))

export async function withHubCatalog(
  run: (fixture: {
    onRpc: NonNullable<MockServerConfig["onRpc"]>
    request: (method: string, input: Schema.JsonObject, location?: "other") => Promise<Response>
    publish: (name:
      | "recovered" | "broken" | "foreign" | "rollback" | "revoked" | "restored"
      | "withdrawn-community" | "damaged-archive" | "damaged-revocations"
    ) => Promise<void>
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

      function rpc(method: string, body: ReturnType<typeof rpcBody>, directory: string) {
        const url = new URL(method, fixture.rpc)
        url.searchParams.set("location[directory]", directory)

        return fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      }

      await run({
        request: (method, input, location) =>
          rpc(method, { input }, location === "other" ? fixture.otherDirectory : fixture.directory),
        async onRpc({ rpcID, method, body }) {
          if (rpcID !== "loginom.hub-catalog") return

          const response = await rpc(method, rpcBody(body), fixture.directory)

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

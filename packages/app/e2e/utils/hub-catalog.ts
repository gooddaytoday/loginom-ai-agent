import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import { isolatedEnv } from "../../../cli/test/fixture/environment"
import { MockRpcError } from "./mock-api"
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
    bundle: (name: "one" | "older" | "many" | "tampered" | "expired" | "foreign" | "incompatible") => Promise<Buffer>
    installedFiles: (id: string) => Promise<readonly { path: string; text: string }[]>
    publish: (name:
      | "recovered" | "broken" | "foreign" | "rollback" | "revoked" | "restored"
      | "withdrawn-community" | "damaged-archive" | "damaged-revocations" | "incompatible"
    ) => Promise<void>
  }) => Promise<void>,
  options: { closed?: boolean; channel?: string; flags?: string } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "loginom-hub-browser-"))

  try {
    const tmp = join(root, "tmp")
    await mkdir(tmp)

    const child = spawn("bun", [backend, root, "test/hub", options.closed ? "device" : "online", options.channel ?? "dev"], {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: isolatedEnv(root, {
        LOGINOM_AI_AGENT_CLI_ROOT: undefined,
        LOGINOM_AI_AGENT_FLAGS: options.flags ?? "hub_import",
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

          if (!response.ok) {
            const error = Schema.decodeUnknownSync(Schema.Struct({ type: Schema.String, message: Schema.String }))(
              await response.json(),
            )

            return new MockRpcError(error)
          }

          return Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Unknown }))(await response.json())
        },
        async bundle(name) {
          const response = await fetch(new URL(`bundle/${name}`, fixture.hub))

          if (!response.ok) throw new Error(`Hub fixture has no bundle ${name}`)

          return Buffer.from(await response.arrayBuffer())
        },
        async installedFiles(id) {
          const path = join(root, "data", "loginom-ai-agent-dev", "hub", "installed", `${id}.json`)

          const data = Schema.decodeUnknownSync(Schema.Struct({
            files: Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })),
          }))(JSON.parse(await readFile(path, "utf8")))

          return data.files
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

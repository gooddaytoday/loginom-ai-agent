import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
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
    scenarioCopy: () => Promise<Response>
    loseUploadReply: () => Promise<void>
    publish: (name:
      | "recovered" | "broken" | "foreign" | "rollback" | "revoked" | "restored"
      | "withdrawn-community" | "damaged-archive" | "damaged-revocations" | "withdrawn-scenario"
    ) => Promise<void>
  }) => Promise<void>,
  scenario = false,
) {
  const root = await mkdtemp(join(tmpdir(), "loginom-hub-browser-"))

  try {
    const tmp = join(root, "tmp")
    await mkdir(tmp)

    const child = spawn("bun", [backend, root, "test/hub", ...(scenario ? ["scenario"] : [])], {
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

    const closed = once(child, "exit")
    const started = once(child, "message", { signal: AbortSignal.timeout(APP_READY_TIMEOUT) })

    try {
      const fixture = await Promise.race([
        started.then(([message]) => ready(message)),
        closed.then(([code]) => {
          throw new Error(`Hub fixture exited during startup (${code})`)
        }),
      ])

      function rpc(method: string, body: ReturnType<typeof rpcBody>, directory: string, rpcID = "loginom.hub-catalog") {
        const url = new URL(method, fixture.rpc)
        url.pathname = `/api/rpc/${rpcID}/${method}`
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
        scenarioCopy: () => fetch(new URL("fixture/scenario-copy", fixture.hub)),
        async loseUploadReply() {
          const response = await fetch(new URL("fixture/lose-upload-reply", fixture.hub), { method: "POST" })
          if (!response.ok) throw new Error("Unable to drop the fixture upload reply")
        },
        async onRpc({ rpcID, method, body }) {
          if (rpcID !== "loginom.hub-catalog" && (!scenario || !["loginom.connection", "loginom.package", "loginom.packages"].includes(rpcID)))
            return

          const response = await rpc(method, rpcBody(body), fixture.directory, rpcID)

          if (!response.ok) {
            const data = Schema.decodeUnknownSync(Schema.Struct({
              type: Schema.String, message: Schema.String, data: Schema.optionalKey(Schema.Unknown),
            }))(await response.json())
            return new MockRpcError(data)
          }

          return Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Unknown }))(await response.json())
        },
        async publish(name) {
          const response = await fetch(new URL(`fixture/${name}`, fixture.hub), { method: "POST" })

          if (!response.ok) throw new Error(`Hub fixture refused to publish ${name}`)
        },
      })
    } finally {
      if (scenario && child.connected) {
        child.disconnect()
        const timer = new AbortController()
        try {
          await Promise.race([
            closed,
            delay(10_000, undefined, { signal: timer.signal }).then(() => child.kill("SIGKILL")),
          ])
        } finally {
          timer.abort()
        }
      } else {
        child.kill()
      }
      await closed
    }
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}

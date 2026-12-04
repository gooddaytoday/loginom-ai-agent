import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { hubSkillState } from "../../../loginom-agent/src/hub-skill-state"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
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

type Release = "recovered" | "broken" | "foreign" | "rollback" | "revoked" | "restored"
  | "withdrawn-community" | "damaged-archive" | "damaged-revocations"
  | "incompatible" | "withdrawn-scenario" | "update" | "missing-previous" | "promotion"

const rpcBody = Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Json }))

export async function withHubCatalog(
  run: (fixture: {
    onRpc: NonNullable<MockServerConfig["onRpc"]>
    request: (method: string, input: Schema.JsonObject, location?: "other") => Promise<Response>
    scenarioCopy: () => Promise<Response>
    setNetworkMode: (mode: NetworkMode.Mode) => Promise<void>
    loseUploadReply: () => Promise<void>
    bundle: (name: "one" | "older" | "many" | "tampered" | "expired" | "foreign" | "incompatible" | "withdrawn-scenario") => Promise<Buffer>
    installedFiles: (id: string) => Promise<readonly { path: string; text: string }[]>
    publish: (name: Release) => Promise<void>
    api: (path: string, input?: Schema.JsonObject, location?: "other") => Promise<Response>
    restart: () => Promise<void>
    requests: () => Promise<number>
  }) => Promise<void>,
  options: { scenario?: boolean | "scenario-without-version"; closed?: boolean; channel?: string; flags?: string } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "loginom-hub-browser-"))

  try {
    const tmp = join(root, "tmp")
    await mkdir(tmp)

    async function start() {
      const scenarioMode = options.scenario === true ? "scenario" : options.scenario
      const child = spawn("bun", [backend, root, "test/hub", options.closed ? "device" : "online", options.channel ?? "dev", ...(scenarioMode ? [scenarioMode] : [])], {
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

      const stop = async () => {
        if (options.scenario && child.connected) {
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

      try {
        const fixture = await Promise.race([
          started.then(([message]) => ready(message)),
          closed.then(([code]) => {
            throw new Error(`Hub fixture exited during startup (${code})`)
          }),
        ])

        return { fixture, stop }
      } catch (error) {
        await stop()
        throw error
      }
    }

    let current = await start()
    let release: Release | undefined

    async function publish(name: Release) {
      const response = await fetch(new URL(`fixture/${name}`, current.fixture.hub), { method: "POST" })

      if (!response.ok) throw new Error(`Hub fixture refused to publish ${name}`)
      release = name
    }

    try {
      function rpc(method: string, body: ReturnType<typeof rpcBody>, directory: string, rpcID = "loginom.hub-catalog") {
        const url = new URL(method, current.fixture.rpc)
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
          rpc(method, { input }, location === "other" ? current.fixture.otherDirectory : current.fixture.directory),
        scenarioCopy: () => fetch(new URL("fixture/scenario-copy", current.fixture.hub)),
        async setNetworkMode(mode) {
          await NetworkMode.save(join(root, "config"), mode)
        },
        async loseUploadReply() {
          const response = await fetch(new URL("fixture/lose-upload-reply", current.fixture.hub), { method: "POST" })
          if (!response.ok) throw new Error("Unable to drop the fixture upload reply")
        },
        async onRpc({ rpcID, method, body }) {
          if (rpcID !== "loginom.hub-catalog" && (!options.scenario || !["loginom.connection", "loginom.package", "loginom.packages"].includes(rpcID)))
            return

          const response = await rpc(method, rpcBody(body), current.fixture.directory, rpcID)

          if (!response.ok) {
            const data = Schema.decodeUnknownSync(Schema.Struct({
              type: Schema.String, message: Schema.String, data: Schema.optionalKey(Schema.Unknown),
            }))(await response.json())
            return new MockRpcError(data)
          }

          return Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Unknown }))(await response.json())
        },
        async bundle(name) {
          const response = await fetch(new URL(`bundle/${name}`, current.fixture.hub))

          if (!response.ok) throw new Error(`Hub fixture has no bundle ${name}`)

          return Buffer.from(await response.arrayBuffer())
        },
        async installedFiles(id) {
          const state = hubSkillState(join(root, "data", "loginom-ai-agent-dev", "hub"))
          const active = state.read(id.slice(id.indexOf(".") + 1)).active
          const record = active && state.load(active)
          if (!record?.valid) throw new Error(`The fixture skill ${id} is not installed`)
          return record.files
        },
        api(path, input, location) {
          const { fixture } = current
          const url = new URL(path, fixture.rpc)
          url.searchParams.set("location[directory]", location === "other" ? fixture.otherDirectory : fixture.directory)

          if (input === undefined) return fetch(url)

          return fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(input),
          })
        },
        publish,
        async requests() {
          const response = await fetch(new URL("fixture/requests", current.fixture.hub))

          if (!response.ok) throw new Error("Could not read the Hub request count")

          return Schema.decodeUnknownSync(Schema.Number)(await response.json())
        },
        async restart() {
          await current.stop()
          current = await start()

          if (release) await publish(release)
        },
      })
    } finally {
      await current.stop()
    }
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}

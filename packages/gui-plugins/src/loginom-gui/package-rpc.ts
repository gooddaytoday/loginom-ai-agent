import { Definition } from "@loginom-ai-agent/loginom-agent/package-list"
import type { Package as ServerPackage } from "@loginom-ai-agent/loginom-host/package-folder"
import { UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { ConnectionSettingsRpc } from "@loginom-ai-agent/loginom-host/settings-rpc"
import type { Rpc } from "@opencode/schema/rpc"
import type { ServerRef } from "@opencode/plugin/gui"
import { Effect, Schema } from "effect"
import type { PackageConnectionIdentity } from "./contract"
import { startupWait, statusPollDelay } from "./machine"
import type { Package, Listing } from "./package-model"
import { profileDirectory } from "./profile-service"

const readErrorKeys = {
  session_limit: "packages.sessionLimit",
  not_connected: "packages.notConnected",
  recovering: "packages.recovering",
  connecting: "packages.connecting",
  connection_failed: "packages.connectionFailed",
  cancelled: "packages.readCancelled",
  connection_changed: "changed",
  unavailable: "packages.readUnavailable",
  search_expired: "packages.searchExpired",
} satisfies Record<Rpc.ErrorName<typeof Definition.methods.search>, string>

const hasErrorType = Schema.is(Schema.Struct({ type: Schema.String }))

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- SAFETY: Validate thrown RPC errors before reading their type.
export function packageReadErrorKey(error: unknown) {
  if (hasErrorType(error)) return Object.entries(readErrorKeys).find(([type]) => type === error.type)?.[1]
}

const isRpcUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

function toPackage(item: typeof ServerPackage.Type, folder: string): Package {
  return { name: item.name, path: item.path, modified: item.modifiedAt, size: item.sizeBytes, folder }
}

export function samePackageConnection(left: PackageConnectionIdentity, right: PackageConnectionIdentity) {
  return left.server === right.server && left.key === right.key && left.generation === right.generation
}

export async function packageConnection(server: ServerRef, signal: AbortSignal) {
  const startup = AbortSignal.any([signal, AbortSignal.timeout(startupWait)])
  const requestSignal = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const directory = await profileDirectory(server, requestSignal(startup))

  if (!directory) throw Error("Loginom location unavailable")

  const location = { directory }
  const { client } = server
  const settings = client.rpc(ConnectionSettingsRpc)

  const status = async (signal: AbortSignal) => {
    while (true) {
      signal.throwIfAborted()

      try {
        const result = await settings.status({}, { location, signal: requestSignal(signal) })

        if (!result.ok) throw Error("Loginom status unavailable")

        if ("value" in result) return result.value
      } catch (error) {
        if (!isRpcUnavailable(error)) throw error
      }

      await Effect.runPromise(Effect.sleep(statusPollDelay), { signal })
    }
  }

  const connection = await status(startup)

  const ready = (value: typeof connection) => value.state === "ready" && !value.browserFailed && !value.recoveryPending

  if (!ready(connection)) return
  const { generation } = connection

  const identify = (value: typeof connection): PackageConnectionIdentity => ({
    server: server.id,
    key: JSON.stringify([value.url, value.username]),
    generation: value.generation,
  })

  const identity = identify(connection)
  const rpc = client.rpc(Definition)

  return {
    identity,
    verify: async (signal: AbortSignal) => {
      const current = await status(signal)

      return ready(current) && samePackageConnection(identify(current), identity)
    },
    list: async (folder: string, signal: AbortSignal): Promise<Listing> => {
      const result = await rpc.list({ folder, generation }, { location, signal })

      return {
        folders: result.entries.filter((item) => item.kind === "folder"),
        packages: result.entries
          .filter((item) => item.kind === "package")
          .map((item) => toPackage(item, result.folder)),
        slow: result.slow,
      }
    },
    search: async (folder: string, text: string, cursor: string | undefined, signal: AbortSignal) => {
      const page = await rpc.search({ folder, text, recursive: true, cursor, generation }, { location, signal })

      return {
        cursor: page.cursor,
        packages: page.entries.map((item) => toPackage(item, page.folder)),
        slow: page.slow,
        truncated: page.truncated,
      }
    },
    upload: async (file: File, signal: AbortSignal) => {
      const content = new Uint8Array(await file.arrayBuffer()).toBase64()

      const entry = await client
        .rpc(UploadRpc)
        .upload({ name: file.name, content, generation }, { location, signal })

      return toPackage(entry, entry.path.slice(0, entry.path.lastIndexOf("/")))
    },
    previewScenario: (item: Pick<HubCard, "id" | "version">, signal: AbortSignal) =>
      client.rpc(HubCatalogRpc).previewScenario({ id: item.id, version: item.version, generation }, {
        location, signal: requestSignal(signal),
      }),
    openScenario: async (ticket: string, signal: AbortSignal) => {
      const entry = await client.rpc(HubCatalogRpc).openScenario({ ticket, folder: "/user" }, {
        location, signal: AbortSignal.any([signal, AbortSignal.timeout(155_000)]),
      })
      if (entry.path !== "/user/" + entry.name) throw Error("Unexpected scenario destination")
      return toPackage(entry, "/user")
    },
  }
}

export type Connection = NonNullable<Awaited<ReturnType<typeof packageConnection>>>
import { HubCatalogRpc, type HubCard } from "@loginom-ai-agent/loginom-agent/hub-catalog"

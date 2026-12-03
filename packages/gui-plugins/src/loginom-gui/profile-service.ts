import { Definition } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import type { Context } from "@opencode/plugin/gui"

export function profileService(ctx: Context) {
  const servers = ctx.servers.list().flatMap((id) => ctx.servers.get(id) ?? [])

  if (ctx.desktop) return servers.find((server) => server.builtin)
  const serving = ctx.servers.get(location.origin)

  if (serving) return serving
  const local = servers.filter((server) => server.local)

  return local.length === 1 ? local.at(0) : undefined
}

export async function profileDirectory(server: ReturnType<typeof profileService>, signal: AbortSignal) {
  const directory =
    server?.data.location.default().directory ||
    (await server?.client.location.get({}, { signal }).catch(() => undefined))?.directory

  return signal.aborted ? undefined : directory
}

export async function profileNetwork(server: NonNullable<ReturnType<typeof profileService>>, signal: AbortSignal) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const directory = await profileDirectory(server, request)
  if (!directory) return
  const status = await server.client.rpc(Definition).status({}, { location: { directory }, signal: request })
  return status.network
}

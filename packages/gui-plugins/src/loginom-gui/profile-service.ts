import type { Context } from "@opencode/plugin/gui"

export function profileService(ctx: Context) {
  const servers = ctx.servers.list().flatMap((id) => ctx.servers.get(id) ?? [])

  if (ctx.desktop) return servers.find((server) => server.builtin)
  const serving = ctx.servers.get(location.origin)

  if (serving) return serving
  const local = servers.filter((server) => server.local)

  return local.length === 1 ? local.at(0) : undefined
}

export function catalogProfileService(ctx: Context) {
  const local = profileService(ctx)

  if (local || ctx.desktop) return local
  const listed = ctx.servers.list()

  // A standalone web client can be connected to one Loginom server on a separate origin.
  return listed.length === 1 && listed[0] ? ctx.servers.get(listed[0]) : undefined
}

export async function profileDirectory(server: ReturnType<typeof profileService>, signal: AbortSignal) {
  return (
    server?.data.location.default().directory ||
    (await server?.client.location.get({}, { signal }).catch(() => undefined))?.directory
  )
}

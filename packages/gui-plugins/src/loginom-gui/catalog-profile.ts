import { HubCatalogRpc, type CatalogResult } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { OwnSkillsRpc, type SkillCard } from "@loginom-ai-agent/loginom-agent/own-skills"
import { usePlugin } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createMemo, createResource, onCleanup } from "solid-js"
import type definition from "./index"
import { profileDirectory, profileService } from "./profile-service"

const isUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

export function useCatalogProfile() {
  const ctx = usePlugin<typeof definition>()
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  const server = () => {
    const local = profileService(ctx)

    if (local || ctx.desktop) return local
    const listed = ctx.servers.list()
    // A standalone web client can be connected to one Loginom server on a separate origin.

    return listed.length === 1 && listed[0] ? ctx.servers.get(listed[0]) : undefined
  }

  const source = createMemo(() => {
    const current = server()

    return current && { server: current, client: current.client }
  })

  const [hub, hubActions] = createResource(source, async (current) => {
    const result = await call(current.server, (options) => current.client.rpc(HubCatalogRpc).list({}, options))
      .catch(() => ({ status: "unavailable" } satisfies CatalogResult))

    return { current, result }
  })

  const [installed, installedActions] = createResource(source, async (current) => {
    const result = await requestHub(current.server, ({ rpc, options }) => rpc.installed({}, options))
      .catch(() => undefined)

    return { current, result }
  })

  const [offline, offlineActions] = createResource(source, async (current) => {
    const result = await requestHub(current.server, ({ rpc, options }) => rpc.offlineInfo({}, options))
      .catch(() => undefined)

    return { current, result }
  })

  const [inventory, actions] = createResource(
    source,
    (current) => request(current.server, ({ rpc, options }) => rpc.list({}, options)).catch(() => undefined),
  )

  function request<A>(
    current: ReturnType<typeof server>,
    run: (input: {
      rpc: ReturnType<typeof ownSkillClient>
      options: { location: { directory: string }; signal: AbortSignal }
    }) => Promise<A>,
    cancellation = lifetime.signal,
  ) {
    return call(current, (options, service) => run({ rpc: ownSkillClient(service), options }), cancellation)
  }

  function requestHub<A>(
    current: ReturnType<typeof server>,
    run: (input: {
      rpc: ReturnType<typeof hubClient>
      options: { location: { directory: string }; signal: AbortSignal }
    }) => Promise<A>,
    cancellation = lifetime.signal,
  ) {
    return call(current, (options, service) => run({ rpc: hubClient(service), options }), cancellation)
  }

  async function call<A>(
    current: ReturnType<typeof server>,
    run: (
      options: { location: { directory: string }; signal: AbortSignal },
      service: NonNullable<ReturnType<typeof server>>,
    ) => Promise<A>,
    cancellation = lifetime.signal,
  ) {
    const signal = AbortSignal.any([lifetime.signal, cancellation, AbortSignal.timeout(12_000)])
    const directory = await profileDirectory(current, signal)

    if (!current || !directory || current !== server()) throw new Error("Skill profile is unavailable")
    signal.throwIfAborted()

    return retry(() => run({ location: { directory }, signal }, current), {
      attempts: 10,
      delay: 100,
      maxDelay: 1000,
      retryIf: (error) => !signal.aborted && isUnavailable(error),
    })
  }

  const currentInventory = () => {
    if (inventory.state === "ready" || inventory.state === "refreshing") return inventory.latest
  }

  function trySkill(current: ReturnType<typeof server>, skill: Pick<SkillCard, "id" | "name">, source: "own" | "hub" = "own") {
    if (!current || current !== server() || lifetime.signal.aborted) return
    builtinContext(ctx).layout.draft({
      server: current.id,
      prompt: ctx.t(source === "hub" ? "catalog.hub.prompt" : "catalog.own.prompt", { name: skill.name }),
      skill: { id: skill.id, name: skill.name },
    })
  }

  return {
    inventory: currentInventory,
    installed: () => (installed.state === "ready" || installed.state === "refreshing") &&
      installed.latest?.current === source() ? installed.latest?.result : undefined,
    refreshInstalled: installedActions.refetch,
    offline: () => (offline.state === "ready" || offline.state === "refreshing") &&
      offline.latest?.current === source() ? offline.latest?.result : undefined,
    refreshOffline: offlineActions.refetch,
    requestHub,
    hub: () => hub.state === "ready" && hub.latest?.current === source() ? hub.latest?.result : undefined,
    hubLoading: () => hub.loading,
    refreshHub: hubActions.refetch,
    loading: () => inventory.loading,
    refresh: actions.refetch,
    request,
    server,
    trySkill,
    signal: lifetime.signal,
  }
}

function ownSkillClient(server: NonNullable<ReturnType<typeof profileService>>) {
  return server.client.rpc(OwnSkillsRpc)
}

function hubClient(server: NonNullable<ReturnType<typeof profileService>>) {
  return server.client.rpc(HubCatalogRpc)
}

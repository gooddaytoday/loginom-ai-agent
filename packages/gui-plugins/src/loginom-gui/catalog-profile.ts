import { OwnSkillsRpc, type SkillCard } from "@loginom-ai-agent/loginom-agent/own-skills"
import { usePlugin } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createResource, onCleanup } from "solid-js"
import type definition from "./index"
import { isRepeat, repeats } from "./conversation-skill-repeat"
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

  const [inventory, actions] = createResource(
    () => {
      const current = server()

      return current && { server: current, client: current.client }
    },
    (current) => request(current.server, ({ rpc, options }) => rpc.list({}, options)).catch(() => undefined),
  )

  async function request<A>(
    current: ReturnType<typeof server>,
    run: (input: {
      rpc: ReturnType<typeof ownSkillClient>
      options: { location: { directory: string }; signal: AbortSignal }
    }) => Promise<A>,
    cancellation = lifetime.signal,
  ) {
    const signal = AbortSignal.any([lifetime.signal, cancellation, AbortSignal.timeout(12_000)])
    const directory = await profileDirectory(current, signal)

    if (!current || !directory || current !== server()) throw new Error("Skill profile is unavailable")
    signal.throwIfAborted()

    return retry(() => run({ rpc: ownSkillClient(current), options: { location: { directory }, signal } }), {
      attempts: 10,
      delay: 100,
      maxDelay: 1000,
      retryIf: (error) => !signal.aborted && isUnavailable(error),
    })
  }

  const currentInventory = () => {
    if (inventory.state === "ready" || inventory.state === "refreshing") return inventory.latest
  }

  function trySkill(current: ReturnType<typeof server>, skill: SkillCard) {
    if (!current || current !== server() || lifetime.signal.aborted) return
    builtinContext(ctx).layout.draft({
      server: current.id,
      prompt: ctx.t(isRepeat(skill) ? "rerun.prompt" : "catalog.own.prompt", { name: skill.name }),
      skill: {
        id: skill.id,
        name: skill.name,
        ...(isRepeat(skill) && { shown: ctx.t("rerun.shown", { name: skill.name }) }),
      },
    })
  }

  return {
    inventory: currentInventory,
    loading: () => inventory.loading,
    refresh: actions.refetch,
    request,
    server,
    trySkill,
    signal: lifetime.signal,
  }
}

/** «Повторять с новым файлом» for the start screen: the switched-on calculations and how to start one. */
export function useRepeats() {
  const profile = useCatalogProfile()

  return () =>
    repeats(profile.inventory()?.skills ?? []).map((skill) => ({
      id: skill.id,
      name: skill.name,
      start: () => profile.trySkill(profile.server(), skill),
    }))
}

function ownSkillClient(server: NonNullable<ReturnType<typeof profileService>>) {
  return server.client.rpc(OwnSkillsRpc)
}

import { ConnectionSettingsRpc } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { LONG_REQUEST_HEADER } from "@opencode/client/promise/api"
import { createKeyed, type Plugin } from "@opencode/plugin/gui"
import { createMemo, createSignal, onCleanup, untrack } from "solid-js"
import type definition from "./index"
import { initial, transition, view } from "./machine"
import { profileDirectory, profileService as findProfileService } from "./profile-service"

type Activated = Extract<ReturnType<typeof transition>["effects"][number], { type: "activated" }>

function awaitingActivation(state: Parameters<typeof transition>[0]) {
  return "submitted" in state && !!state.submitted
}

export function profileService(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  callbacks: { activated(status: Activated["status"]): void; abandoned(): void },
) {
  const server = createMemo(() => findProfileService(ctx))

  const client = () => server()?.client
  const [state, setState] = createSignal(initial)
  const page = createMemo(() => view(state()))
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let statusRequest: { pendingRefresh?: () => void } | undefined

  function afterStatus(refresh: () => void) {
    if (statusRequest) statusRequest.pendingRefresh = refresh
    else refresh()
  }

  function dispatch(event: Parameters<typeof transition>[1]) {
    const previous = untrack(state)
    const next = transition(previous, event)
    const finished = awaitingActivation(previous) && !awaitingActivation(next.state)

    if (finished && !next.effects.some((effect) => effect.type === "activated")) callbacks.abandoned()

    setState(next.state)
    next.effects.forEach(run)
  }

  function run(effect: ReturnType<typeof transition>["effects"][number]) {
    if (effect.type === "activated") {
      callbacks.activated(effect.status)

      return
    }

    if (effect.type === "cancel") {
      clearTimeout(timer)
      controller?.abort()
      statusRequest = undefined

      return
    }

    const request = async () => {
      const latest = untrack(state)
      const startup = effect.type === "status" && latest.type === "loading" ? latest : undefined
      const now = Date.now()

      if (startup && now >= startup.until) {
        dispatch({ type: "status", attempt: effect.attempt, now, result: undefined })

        return
      }

      controller = new AbortController()

      if (effect.type === "status") statusRequest = {}
      const canceled = controller.signal
      const timeout = effect.type === "check" ? 245_000 : effect.type === "status" && effect.retryProfile ? 35_000 : 12_000

      const deadline = startup
        ? Math.min(timeout, startup.until - now)
        : effect.type === "status" ? Math.min(timeout, effect.timeout ?? timeout) : timeout

      const signal = AbortSignal.any([canceled, AbortSignal.timeout(deadline)])
      const target = untrack(server)
      const current = target?.client

      const directory = await profileDirectory(target, signal)

      if (canceled.aborted) return

      const rpc = current?.rpc(ConnectionSettingsRpc)
      const options = directory ? { location: { directory }, signal } : undefined

      switch (effect.type) {
        case "acknowledge":
        case "recover": {
          const result = options && await (effect.type === "acknowledge"
            ? rpc?.acknowledgePendingNotice({ id: effect.id }, options)
            : rpc?.recover(effect.input, options))?.catch(() => ({
              ok: false as const,
              issue: effect.type === "recover" ? "recoverFailed" as const : "acknowledgeFailed" as const,
            }))

          dispatch({ type: effect.type === "recover" ? "recovered" : "status", attempt: effect.attempt, now: Date.now(), result })
          break
        }

        case "status": {
          const plugin = startup && options
            ? await current?.plugin.list({ location: options.location }, { signal })
                .then(({ data }) => data.find((entry) => entry.id === "loginom.product")?.state.status ?? "starting")
                .catch(() => "failed")
            : undefined

          const result = !options || plugin === "failed"
            ? undefined
            : plugin === "starting" ? { ok: true as const, state: "starting" as const }
            : await rpc?.status(effect.retryProfile ? { retryProfile: true } : {}, options).catch(() => undefined)

          if (canceled.aborted) return

          const value = result?.ok && "value" in result ? result.value : undefined

          const probe = value?.state === "ready" && options
            ? await rpc?.probe({}, options).catch(() => undefined)
            : undefined

          const confirmed = probe?.reachable && options && !signal.aborted
            ? await rpc?.status({}, options).catch(() => undefined)
            : undefined

          const latest = confirmed ?? result

          const status = latest?.ok && "value" in latest ? latest.value : undefined

          const reachable = confirmed !== undefined && !signal.aborted
            && status?.state === "ready" && status.generation === value?.generation

          if (canceled.aborted) return

          const pendingRefresh = statusRequest?.pendingRefresh
          statusRequest = undefined
          dispatch({
            type: "status",
            attempt: effect.attempt,
            now: Date.now(),
            result: status ? { ok: true, value: { ...status, reachable } } : latest,
          })
          pendingRefresh?.()
          break
        }

        case "check": {
          const result = options && (await rpc?.check(effect.input, {
            ...options,
            headers: { [LONG_REQUEST_HEADER]: "1" },
          }).catch(() => undefined))

          dispatch({ type: "checked", attempt: effect.attempt, result: result ?? { ok: false, issue: "unavailable" } })
          break
        }

        case "save": {
          const result = options && (await rpc?.save(effect.input, options).catch(() => undefined))
          dispatch({
            type: "saved",
            attempt: effect.attempt,
            now: Date.now(),
            result: result ?? { ok: false, issue: "saveFailed" },
          })
          break
        }
      }
    }

    if (effect.type === "status" && effect.delay) {
      timer = setTimeout(() => void request(), effect.delay)

      return
    }

    void request()
  }

  const reload = () => dispatch({ type: "target", available: !!client(), now: Date.now() })
  createKeyed(client, (target) => {
    const events = target.rpc(ConnectionSettingsRpc).events

    for (const outcome of ["applied", "failed", "ready"] as const) {
      onCleanup(events.on(outcome, ({ data }) => dispatch({ type: "application", ...data, now: Date.now() })))
    }

    reload()
  }, { otherwise: reload })
  onCleanup(() => dispatch({ type: "disposed" }))

  return { server, client, page, dispatch, afterStatus }
}

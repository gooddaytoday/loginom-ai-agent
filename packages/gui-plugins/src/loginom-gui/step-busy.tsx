import { LoginomWorkRpc } from "@loginom-ai-agent/loginom-agent/work-contract"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionID } from "@opencode/schema/session-id"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"
import { busySnapshot } from "./step-phrase"

const pollDelay = 2_000

export function StepBusy(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const [protectedSession, setProtectedSession] = createSignal<string>()
  const sessionKey = () => JSON.stringify([props.session.key, props.session.directory])
  const target = createMemo(
    () => {
      const session = props.session

      if (session.pending) return

      return {
        key: sessionKey(),
        id: SessionID.make(session.id),
        client: session.server.client,
        location: { directory: session.directory },
      }
    },
    undefined,
    { equals: (a, b) => a?.key === b?.key && a?.client === b?.client },
  )

  createKeyed(target, ({ key, id, client, location }) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let request: AbortController | undefined

    const refresh = async () => {
      clearTimeout(timer)
      request?.abort()
      request = new AbortController()

      const { signal } = request

      try {
        const { busy } = await client
          .rpc(LoginomWorkRpc)
          .busy({ sessionID: id }, { location, signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]) })

        if (!signal.aborted) setProtectedSession(busy?.active ? key : undefined)
      } catch {
        // A failed read does not settle the protected operation.
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void refresh(), pollDelay)
      }
    }

    const latest = createMemo(
      () => {
        const session = props.session
        const message = session.server.data.session.message.list(id).findLast((message) => message.type === "assistant")
        const call = message?.content.findLast((part) => part.type === "tool" && part.name.startsWith("loginom_"))

        if (call?.type !== "tool") return {}

        const status = call.state.status
        const busy = status === "running" ? busySnapshot(call.state.metadata.loginom) : undefined

        return { id: call.id, status, busy }
      },
      undefined,
      {
        equals: (a, b) =>
          a?.id === b?.id &&
          a?.status === b?.status &&
          a?.busy?.windowId === b?.busy?.windowId &&
          a?.busy?.operationId === b?.busy?.operationId &&
          a?.busy?.active === b?.busy?.active,
      },
    )

    createKeyed(latest, (update) => {
      if (update.busy?.active) setProtectedSession(key)

      void refresh()
    })

    onCleanup(() => {
      clearTimeout(timer)
      request?.abort()
    })
  })

  return (
    <Show when={protectedSession() === sessionKey()}>
      <p
        class="mx-3 mt-2 mb-1 flex items-start gap-2 rounded-md bg-v2-state-bg-warning px-2 py-1 text-13-regular font-medium text-v2-text-text-base md:me-14"
        role="status"
      >
        <Icon
          name="outline-hexagonal-warning"
          size="small"
          class="mt-0.5 shrink-0 text-v2-state-fg-warning"
          aria-hidden="true"
        />
        {ctx.t("phase.protected")}
      </p>
    </Show>
  )
}

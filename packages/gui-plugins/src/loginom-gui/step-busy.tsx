import { LoginomWorkRpc } from "@loginom-ai-agent/loginom-agent/work-contract"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { SessionID } from "@opencode/schema/session-id"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"
import { observeProtection, type Protection } from "./step-busy-state"
import { busySnapshot } from "./step-phrase"

const pollDelay = 2_000

export function StepBusy(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const [protection, setProtection] = createSignal<Protection>()
  const target = createMemo(
    () => {
      const session = props.session

      if (session.pending) return

      return {
        key: session.key,
        id: SessionID.make(session.id),
        client: session.server.client,
        location: { directory: session.directory },
      }
    },
    undefined,
    {
      equals: (a, b) => a?.key === b?.key && a?.client === b?.client && a?.location.directory === b?.location.directory,
    },
  )

  const latest = createMemo(
    () => {
      const session = props.session

      if (session.pending) return

      const message = session.server.data.session.message
        .list(session.id)
        .findLast((message) => message.type === "assistant")
      const call = message?.content.findLast((part) => part.type === "tool" && part.name.startsWith("loginom_"))

      if (call?.type !== "tool") return { session: session.key }

      const status = call.state.status
      const busy = status === "running" ? busySnapshot(call.state.metadata.loginom) : undefined

      return { session: session.key, id: call.id, status, busy }
    },
    undefined,
    {
      equals: (a, b) =>
        a?.session === b?.session &&
        a?.id === b?.id &&
        a?.status === b?.status &&
        a?.busy?.windowId === b?.busy?.windowId &&
        a?.busy?.operationId === b?.busy?.operationId &&
        a?.busy?.active === b?.busy?.active,
    },
  )

  createKeyed(latest, ({ session, busy }) => {
    if (busy) setProtection((current) => observeProtection(current, { session, source: "progress", busy }))
  })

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

        if (!signal.aborted)
          setProtection((current) => observeProtection(current, { session: key, source: "rpc", busy }))
      } catch {
        // A failed read does not settle the protected operation.
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void refresh(), pollDelay)
      }
    }

    createKeyed(latest, () => void refresh())

    onCleanup(() => {
      clearTimeout(timer)
      request?.abort()
    })
  })

  return (
    <Show when={protection()?.session === props.session.key}>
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

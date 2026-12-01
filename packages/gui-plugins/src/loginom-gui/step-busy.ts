import { LoginomWorkRpc } from "@loginom-ai-agent/loginom-agent/work-contract"
import type { OpenCodeEvent } from "@opencode/client/promise"
import { createKeyed, type MountedSession } from "@opencode/plugin/gui"
import { SessionID } from "@opencode/schema/session-id"
import { createMemo, createSignal, onCleanup } from "solid-js"
import { transition, type Protection } from "./step-protection-machine"
import { busySnapshot } from "./step-phrase"

const pollDelay = 2_000

type SettledToolEvent = Extract<OpenCodeEvent, { type: "session.tool.success" | "session.tool.failed" }>

export function createStepProtection(session: () => MountedSession | undefined) {
  const [protection, setProtection] = createSignal<Protection>()

  const active = createMemo(() => {
    const current = protection()

    if (current?.session === session()?.key) return current
  })

  createKeyed(
    () => {
      const current = session()

      const location = current?.location

      if (current && !current.pending && location) return { key: current.key, id: current.id, server: current.server, location }
    },
    ({ key, id, server, location }) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let request: AbortController | undefined

      const refresh = async () => {
        clearTimeout(timer)
        request?.abort()
        request = new AbortController()

        const { signal } = request

        try {
          const { busy } = await server.client
            .rpc(LoginomWorkRpc)
            .busy(
              { sessionID: SessionID.make(id) },
              {
                location,
                headers: { "x-opencode-session": id },
                signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
              },
            )

          if (!signal.aborted)
            setProtection((current) => transition(current, { session: key, type: "snapshot", busy }))
        } catch {
          // A failed read does not settle the protected operation.
        } finally {
          if (!signal.aborted) timer = setTimeout(() => void refresh(), pollDelay)
        }
      }

      const observeBusy = (busy: NonNullable<ReturnType<typeof busySnapshot>>) => {
        const previous = protection()
        const next = transition(previous, { session: key, type: "progress", busy })

        if (previous !== next) setProtection(next)

        // An end can arrive before the first snapshot returns. Discard that pre-event read too.
        return !busy.active || previous !== next
      }

      const settled = ({ data }: SettledToolEvent) => {
        if (data.sessionID !== id) return

        const busy = busySnapshot(data.metadata?.loginom)
        const ended = busy?.active === false && observeBusy(busy)

        if (ended || data.metadata?.loginomPending === true) void refresh()
      }

      // Each event arrives here even when a batch leaves the transcript with only the final tool state.
      const progress = server.data.on("session.tool.progress", ({ data }) => {
        if (data.sessionID !== id) return

        const busy = busySnapshot(data.metadata.loginom)

        if (busy && observeBusy(busy)) void refresh()
      })

      const success = server.data.on("session.tool.success", settled)
      const failure = server.data.on("session.tool.failed", settled)

      void refresh()
      onCleanup(() => {
        progress()
        success()
        failure()
        clearTimeout(timer)
        request?.abort()
      })
    },
    {
      equals: (a, b) =>
        a.key === b.key &&
        a.server === b.server &&
        a.location.directory === b.location.directory &&
        a.location.workspaceID === b.location.workspaceID,
    },
  )

  const row = createMemo(() => {
    const current = session()
    const protectedOperation = active()

    if (!current || !protectedOperation) return

    // A follow-up wait may report the same operation as the earlier pending row. Show it on the latest step.
    const messages = current.server.data.session.message.list(current.id)

    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]

      if (message?.type !== "assistant") continue

      for (let row = message.content.length - 1; row >= 0; row--) {
        const part = message.content[row]

        if (part?.type !== "tool" || !part.name.startsWith("loginom_")) continue

        const state = part.state

        if (state.status !== "running" && state.status !== "completed") continue

        const metadata = state.metadata

        if (!metadata || (state.status === "completed" && metadata.loginomPending !== true)) continue

        const busy = busySnapshot(metadata.loginom)

        // Running history keeps the submitted operation ID when the ephemeral progress metadata is absent.
        const matches = busy
          ? busy.active && busy.windowId === protectedOperation.windowId && busy.operationId === protectedOperation.operationId
          : state.status === "running" &&
            (state.input.operation_id === protectedOperation.operationId ||
              (protectedOperation.invocation?.turn === message.id && protectedOperation.invocation.call === part.id))

        if (matches) return { metadata, messageID: message.id, toolCallID: part.id }
      }
    }
  })

  return { active, row }
}

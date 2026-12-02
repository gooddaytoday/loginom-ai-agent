import type { Busy, BusySnapshot, Invocation } from "@loginom-ai-agent/loginom-host/step-progress"

export type Protection = {
  session: string
  windowId: (typeof Busy.Type)["windowId"]
  operationId: (typeof Busy.Type)["operationId"]
  invocation?: typeof Invocation.Type
}

type Event = { session: string } & (
  | { type: "snapshot"; busy: typeof BusySnapshot.Type | null }
  | { type: "progress"; busy: typeof Busy.Type }
)

export function transition(current: Protection | undefined, { session, type, busy }: Event) {
  const sameSession = current?.session === session
  const sameOperation = sameSession && busy?.windowId === current.windowId && busy.operationId === current.operationId

  if (busy?.active) {
    const invocation = type === "snapshot" ? busy.invocation : undefined

    if (sameOperation) {
      if (!invocation || (current.invocation?.turn === invocation.turn && current.invocation.call === invocation.call))
        return current

      return { ...current, invocation }
    }

    return { session, windowId: busy.windowId, operationId: busy.operationId, invocation }
  }

  if (sameSession && (type === "snapshot" || sameOperation)) return

  return current
}

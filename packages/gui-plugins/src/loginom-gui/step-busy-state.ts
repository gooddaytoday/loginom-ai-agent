import type { busySnapshot } from "./step-phrase"

type BusySnapshot = NonNullable<ReturnType<typeof busySnapshot>>

export type Protection = {
  session: string
  windowId: BusySnapshot["windowId"]
  operationId: BusySnapshot["operationId"]
}

type Observation = { session: string } & (
  | { source: "rpc"; busy: BusySnapshot | null }
  | { source: "event"; busy: BusySnapshot }
)

export function observeProtection(current: Protection | undefined, { session, source, busy }: Observation) {
  const sameSession = current?.session === session
  const sameOperation = sameSession && busy?.windowId === current.windowId && busy.operationId === current.operationId

  if (busy?.active) return sameOperation ? current : { session, windowId: busy.windowId, operationId: busy.operationId }

  if (sameSession && (source === "rpc" || sameOperation)) return

  return current
}

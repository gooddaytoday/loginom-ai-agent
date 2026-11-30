import type { busySnapshot } from "./step-phrase"

type BusySnapshot = NonNullable<ReturnType<typeof busySnapshot>>

export type Protection = {
  session: string
  windowId: BusySnapshot["windowId"]
  operationId: BusySnapshot["operationId"]
}

type Observation = { session: string } & (
  | { source: "rpc"; busy: BusySnapshot | null }
  | { source: "progress"; busy: BusySnapshot }
)

export function observeProtection(current: Protection | undefined, { session, source, busy }: Observation) {
  if (busy?.active) return { session, windowId: busy.windowId, operationId: busy.operationId }
  if (current?.session !== session) return current

  if (source === "rpc" || (busy?.windowId === current.windowId && busy.operationId === current.operationId)) return
  return current
}

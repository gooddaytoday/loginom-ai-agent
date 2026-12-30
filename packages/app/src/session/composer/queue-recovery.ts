import { createSignal } from "solid-js"
import type { useTabs } from "@/shell/tabs/tabs"
import type { ServerConnection } from "@/runtime/server/registry"

export function queueRecoveryRequests(
  tabs: Pick<ReturnType<typeof useTabs>, "state">,
  server: ServerConnection.Key,
  sessionID: string,
) {
  return tabs.state({ type: "session", server, sessionId: sessionID }, "queue-recovery", () => {
    const [pending, setPending] = createSignal<readonly string[]>([])

    return {
      pending,
      request: (id: string) => setPending((items) => (items.includes(id) ? items : [...items, id])),
      take: () => setPending((items) => items.slice(1)),
    }
  })
}

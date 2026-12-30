import { useQuery } from "@tanstack/solid-query"
import { type Accessor, createMemo, createRoot, onCleanup } from "solid-js"
import { loadHomeSessionIndex, type HomeSessionEvents } from "@/context/global-sync/home-session-index"
import type { ServerSync } from "@/context/server-sync"

export function createHomeSessionQueries(input: {
  focusedSync: Accessor<Pick<ServerSync, "homeSessions" | "queryClient">>
  focusedContext: Accessor<
    | {
        sdk: {
          client: {
            v2: {
              session: {
                list: Parameters<typeof loadHomeSessionIndex>[0]
              }
            }
          }
        }
      }
    | undefined
  >
}) {
  return createMemo(() => {
    const sync = input.focusedSync()
    const ctx = input.focusedContext()
    const cache = sync.homeSessions
    const client = () => sync.queryClient
    let dispose = () => {}
    const state = createRoot((d) => {
      dispose = d
      const events = useQuery(
        () => ({
          queryKey: cache.eventsKey,
          queryFn: async (): Promise<HomeSessionEvents> => ({ sequence: 0, entries: [] }),
          initialData: { sequence: 0, entries: [] } satisfies HomeSessionEvents,
          enabled: false,
        }),
        client,
      )
      const index = useQuery(
        () => ({
          queryKey: cache.indexKey,
          enabled: !!ctx,
          queryFn: async ({ signal }) => {
            if (!ctx) return { sessions: [], eventSequence: 0 }
            const eventSequence = cache.eventSequence()
            const loaded = await loadHomeSessionIndex(
              (params, options) => ctx.sdk.client.v2.session.list(params, options),
              eventSequence,
              signal,
            )
            cache.complete(eventSequence)
            return loaded
          },
          retry: false,
          staleTime: 30_000,
          refetchOnMount: true,
          refetchOnReconnect: true,
        }),
        client,
      )
      return { cache, events, index }
    })
    onCleanup(dispose)
    return state
  })
}

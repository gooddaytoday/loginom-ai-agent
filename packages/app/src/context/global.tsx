import { createSimpleContext } from "@opencode-ai/ui/context"
import { createEffect, createMemo, createRoot, getOwner, onCleanup, type Owner } from "solid-js"
import { createStore } from "solid-js/store"
import { createServerProjects, RECENTLY_CLOSED_DISPLAY_LIMIT, ServerConnection, useServer } from "./server"
import { pathKey } from "@/utils/path-key"
import { serverAuthIsolationKey, serverIdentityKey, useServerHealth } from "@/utils/server-health"
import { createServerSdkContext } from "./server-sdk"
import { createServerSyncContext } from "./server-sync"
import { clearTerminalHandoff } from "@/pages/session/handoff"
import { clearTerminalAuthState } from "./terminal"
import { QueryClient } from "@tanstack/solid-query"
import type { ServerScope } from "@/utils/server-scope"

export function createServerContextRegistry<T>(input: {
  owner: Owner | null
  create: (conn: ServerConnection.Any) => T
}) {
  const entries = new Map<ServerConnection.Key, { auth: string; dispose: () => void; value: T }>()

  const disposeEntry = (key: ServerConnection.Key) => {
    const existing = entries.get(key)
    if (!existing) return
    entries.delete(key)
    clearTerminalHandoff(existing.auth)
    existing.dispose()
  }

  const disposeAll = () => {
    for (const key of Array.from(entries.keys())) {
      disposeEntry(key)
    }
  }

  onCleanup(disposeAll)

  const ensure = (conn: ServerConnection.Any) => {
    const key = ServerConnection.key(conn)
    const auth = serverIdentityKey(conn)
    const existing = entries.get(key)
    if (existing && existing.auth === auth) return existing.value
    if (existing) disposeEntry(key)
    const root = createRoot((dispose) => {
      const value = input.create(conn)
      return { auth, dispose, value }
    }, input.owner ?? undefined)
    entries.set(key, root)
    return root.value
  }

  const prune = (list: ServerConnection.Any[]) => {
    const active = new Set(list.map((conn) => ServerConnection.key(conn)))
    for (const key of Array.from(entries.keys())) {
      if (!active.has(key)) disposeEntry(key)
    }
  }

  return { ensure, prune, disposeAll, size: () => entries.size }
}

export const { use: useGlobal, provider: GlobalProvider } = createSimpleContext({
  name: "Global",
  init: () => {
    const server = useServer()
    const serverHealth = useServerHealth(
      () => server.list,
      () => true,
    )
    const [store, setStore] = createStore({
      settings: {
        serverKey: undefined as ServerConnection.Key | undefined,
      },
    })

    const settingsServer = createMemo(() => {
      const list = server.list
      return list.find((conn) => ServerConnection.key(conn) === store.settings.serverKey) ?? list[0]
    })

    createEffect(() => {
      const conn = settingsServer()
      const key = conn ? ServerConnection.key(conn) : undefined
      if (store.settings.serverKey !== key) setStore("settings", "serverKey", key)
    })

    const owner = getOwner()
    const registry = createServerContextRegistry<ServerCtx>({
      owner,
      create: (conn) => {
        const key = ServerConnection.key(conn)
        return createServerCtx(conn, server.scope(key), server.projects.forServer(key))
      },
    })

    createMemo(() => {
      for (const conn of server.list) {
        registry.ensure(conn)
      }
    })

    createEffect(() => {
      registry.prune(server.list)
    })

    return {
      servers: {
        list: () => server.list,
        health: serverHealth,
      },
      settings: {
        server: {
          get key() {
            return store.settings.serverKey
          },
          selected: settingsServer,
          set(key: ServerConnection.Key) {
            if (store.settings.serverKey !== key) setStore("settings", "serverKey", key)
          },
        },
      },
      ensureServerCtx(conn: ServerConnection.Any) {
        return registry.ensure(conn)
      },
    }
  },
})

export function createServerQueryClient() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnReconnect: false,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
      },
    },
  })
  queryClient.mount()
  onCleanup(() => {
    void queryClient.cancelQueries().catch(() => {})
    queryClient.clear()
    queryClient.unmount()
  })
  return queryClient
}

export function evictServerQueries(queryClient: QueryClient, scope: ServerScope, serverKey: ServerConnection.Key) {
  const predicate = (query: { queryKey: readonly unknown[] }) =>
    query.queryKey[0] === scope || (query.queryKey[0] === "home" && query.queryKey[2] === serverKey)
  void queryClient.cancelQueries({ predicate }).catch(() => {})
  queryClient.removeQueries({ predicate })
}

function createServerCtx(
  conn: ServerConnection.Any,
  scope: ServerScope,
  projects: ReturnType<typeof createServerProjects>,
) {
  const authFingerprint = serverAuthIsolationKey(conn)
  if (authFingerprint) {
    onCleanup(() => clearTerminalAuthState(scope, authFingerprint))
  }
  const queryClient = createServerQueryClient()
  const sdk = createServerSdkContext(conn, scope)
  const sync = createServerSyncContext(sdk, queryClient)

  function enrich(project: { worktree: string; expanded: boolean }) {
    const [childStore] = sync.child(project.worktree, { bootstrap: false })
    const projectID = childStore.project
    const metadata = projectID
      ? sync.data.project.find((x) => x.id === projectID)
      : sync.data.project.find((x) => x.worktree === project.worktree)

    // Preserve local icon override from per-workspace localStorage cache (childStore.icon).
    // Without this, different subdirectories of the same git repo would share the same
    // icon from the database instead of using their individual overrides.
    const base = { ...metadata, ...project }
    if (childStore.icon) {
      return { ...base, icon: { ...base.icon, override: childStore.icon } }
    }
    return base
  }

  const projectsList = createMemo(() => projects.list().map(enrich))
  const recentlyClosedList = createMemo(() => {
    const known = new Set(sync.data.project.map((project) => pathKey(project.worktree)))
    return projects
      .recentlyClosed()
      .filter((worktree) => known.has(pathKey(worktree)))
      .slice(0, RECENTLY_CLOSED_DISPLAY_LIMIT)
      .map((worktree) => enrich({ worktree, expanded: false }))
  })

  const isLocal = ServerConnection.local(conn)

  return {
    queryClient,
    sdk,
    sync,
    isLocal,
    projects: {
      ...projects,
      list: projectsList,
      recentlyClosed: recentlyClosedList,
    },
  }
}

export type ServerCtx = ReturnType<typeof createServerCtx>

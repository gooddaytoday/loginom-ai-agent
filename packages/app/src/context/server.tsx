import { createSimpleContext } from "@opencode-ai/ui/context"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { type Accessor, batch, createEffect, createMemo } from "solid-js"
import { createStore, reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import { Persist, persisted, removePersisted } from "@/utils/persist"
import { pathKey } from "@/utils/path-key"
import { invalidateServerHealthCache, serverRequiresAuth } from "@/utils/server-health"
import { ServerScope } from "@/utils/server-scope"
import { type Platform, usePlatform } from "./platform"

type StoredProject = { worktree: string; expanded: boolean }
type StoredServer = string | (ServerConnection.HttpBase & { requiresAuth?: boolean }) | ServerConnection.Http
type ServerProjectState = {
  projects: Record<string, StoredProject[]>
  lastProject: Record<string, string>
  recentlyClosed: Record<string, string[]>
}
const HEALTH_POLL_INTERVAL_MS = 10_000
// The store retains more history than is displayed. Consumers filter recently closed entries
// against the live project list (dropping deleted projects) and then cap the visible count via
// RECENTLY_CLOSED_DISPLAY_LIMIT. Retaining extra history ensures entries that are temporarily
// filtered out do not evict still-visible ones from the persisted store.
const RECENTLY_CLOSED_HISTORY_LIMIT = 16
export const RECENTLY_CLOSED_DISPLAY_LIMIT = 5

export function normalizeServerUrl(input: string) {
  const trimmed = input.trim()
  if (!trimmed) return
  const withProtocol = /^https?:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`
  return withProtocol.replace(/\/+$/, "")
}

export function serverName(conn?: ServerConnection.Any, ignoreDisplayName = false) {
  if (!conn) return ""
  if (conn.displayName && !ignoreDisplayName) return conn.displayName
  return conn.http.url.replace(/^https?:\/\//, "").replace(/\/+$/, "")
}

export function isLocalHost(url: string) {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
  if (parsed.username || parsed.password) return false
  return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizedServerKey(url: string) {
  return ServerConnection.Key.make(normalizeServerUrl(url) ?? url)
}

function storedServerDetails(entry: unknown) {
  if (typeof entry === "string") return { url: entry, requiresAuth: false }
  if (!isRecord(entry)) return
  const http = isRecord(entry.http) ? entry.http : entry
  if (typeof http.url !== "string") return
  return { url: http.url, requiresAuth: entry.requiresAuth === true || Boolean(http.username) }
}

export function migrateCanonicalLocalServerState(value: unknown, canonicalLocalServer?: ServerConnection.Key) {
  if (!canonicalLocalServer || canonicalLocalServer === "local") return value
  if (!isRecord(value)) return value
  const projects = isRecord(value.projects) ? value.projects : undefined
  const lastProject = isRecord(value.lastProject) ? value.lastProject : undefined
  const previousProjects = projects?.[canonicalLocalServer]
  const previousLastProject = lastProject?.[canonicalLocalServer]
  if (!Array.isArray(previousProjects) && typeof previousLastProject !== "string") return value

  const next = { ...value }
  if (projects && Array.isArray(previousProjects)) {
    const local = Array.isArray(projects.local) ? projects.local : []
    const worktrees = new Set(
      local.flatMap((project) => (isRecord(project) && typeof project.worktree === "string" ? [project.worktree] : [])),
    )
    const migrated = previousProjects.filter((project) => {
      if (!isRecord(project) || typeof project.worktree !== "string") return true
      if (worktrees.has(project.worktree)) return false
      worktrees.add(project.worktree)
      return true
    })
    const nextProjects: Record<string, unknown> = { ...projects, local: [...local, ...migrated] }
    delete nextProjects[canonicalLocalServer]
    next.projects = nextProjects
  }
  if (lastProject && typeof previousLastProject === "string") {
    const nextLastProject = { ...lastProject }
    if (typeof nextLastProject.local !== "string") nextLastProject.local = previousLastProject
    delete nextLastProject[canonicalLocalServer]
    next.lastProject = nextLastProject
  }
  return next
}

export function createServerProjects<T extends ServerProjectState>(input: {
  scope: Accessor<ServerScope>
  store: Store<T>
  setStore: SetStoreFunction<T>
}) {
  const setStore = input.setStore as unknown as SetStoreFunction<ServerProjectState>
  const current = () => input.store.projects[input.scope()] ?? []
  const currentClosed = () => input.store.recentlyClosed?.[input.scope()] ?? []
  const remove = (directory: string) => {
    setStore(
      "projects",
      input.scope(),
      current().filter((project) => project.worktree !== directory),
    )
  }
  return {
    list: current,
    recentlyClosed: currentClosed,
    remove,
    open(directory: string) {
      const scope = input.scope()
      const key = pathKey(directory)
      const closed = currentClosed()
      if (closed.some((worktree) => pathKey(worktree) === key)) {
        setStore(
          "recentlyClosed",
          scope,
          closed.filter((worktree) => pathKey(worktree) !== key),
        )
      }
      if (current().some((project) => project.worktree === directory)) return
      setStore("projects", scope, [{ worktree: directory, expanded: true }, ...current()])
    },
    // User-initiated close: removes the project and records it in recently closed.
    // Internal, non-user removals (e.g. sandbox/worktree normalization) should use remove().
    close(directory: string) {
      remove(directory)
      const key = pathKey(directory)
      const closed = [directory, ...currentClosed().filter((worktree) => pathKey(worktree) !== key)].slice(
        0,
        RECENTLY_CLOSED_HISTORY_LIMIT,
      )
      setStore("recentlyClosed", input.scope(), closed)
    },
    expand(directory: string) {
      const index = current().findIndex((project) => project.worktree === directory)
      if (index !== -1) setStore("projects", input.scope(), index, "expanded", true)
    },
    collapse(directory: string) {
      const index = current().findIndex((project) => project.worktree === directory)
      if (index !== -1) setStore("projects", input.scope(), index, "expanded", false)
    },
    move(directory: string, toIndex: number) {
      const fromIndex = current().findIndex((project) => project.worktree === directory)
      if (fromIndex === -1 || fromIndex === toIndex) return
      const next = [...current()]
      const [item] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, item)
      setStore("projects", input.scope(), next)
    },
    last() {
      return input.store.lastProject[input.scope()]
    },
    touch(directory: string) {
      setStore("lastProject", input.scope(), directory)
    },
  }
}

export function stripServerPassword(conn: ServerConnection.Http): ServerConnection.Http {
  const http: ServerConnection.HttpBase = { url: conn.http.url }
  if (conn.http.username) http.username = conn.http.username
  const next: ServerConnection.Http = { type: "http", http }
  if (conn.displayName) next.displayName = conn.displayName
  if (conn.label) next.label = conn.label
  if (Boolean(conn.http.password) || conn.authToken === true || conn.requiresAuth === true) next.requiresAuth = true
  return next
}

export function stripPersistedServerPasswords(value: unknown, onMigrated?: (urls: string[]) => void) {
  if (!isRecord(value) || !Array.isArray(value.list)) return value
  let changed = false
  const migratedUrls: string[] = []
  const list = value.list.map((entry) => {
    if (!isRecord(entry)) return entry
    if (isRecord(entry.http)) {
      if (!("password" in entry.http) && !("authToken" in entry)) return entry
      changed = true
      const hadAuth = Boolean(entry.http.password) || entry.authToken === true || entry.requiresAuth === true
      const http = { ...entry.http }
      delete http.password
      const next: Record<string, unknown> = { ...entry, http }
      delete next.authToken
      if (hadAuth) {
        next.requiresAuth = true
        if (typeof entry.http.url === "string") migratedUrls.push(entry.http.url)
      }
      return next
    }
    if (!("password" in entry)) return entry
    changed = true
    const hadAuth = Boolean(entry.password) || entry.requiresAuth === true
    const next = { ...entry }
    delete next.password
    if (hadAuth) {
      next.requiresAuth = true
      if (typeof entry.url === "string") migratedUrls.push(entry.url)
    }
    return next
  })
  if (!changed) return value
  if (migratedUrls.length > 0) onMigrated?.(migratedUrls)
  return { ...value, list }
}

export function purgeMigratedServerCaches(input: {
  scope: ServerScope
  directories: Iterable<string>
  platform?: Platform
}) {
  const seen = new Set<string>()
  for (const directory of input.directories) {
    if (!directory || seen.has(directory)) continue
    seen.add(directory)
    void removePersisted(Persist.serverWorkspace(input.scope, directory, "vcs", ["vcs.v1"]), input.platform)
    void removePersisted(Persist.serverWorkspace(input.scope, base64Encode(directory), "terminal"), input.platform)
  }
}

export type SessionCredentials = {
  username?: string
  password?: string
}

export function resolveServerList(input: {
  props?: Array<ServerConnection.Any>
  stored: StoredServer[]
  sessionCredentials?: Record<string, SessionCredentials | undefined>
}): Array<ServerConnection.Any> {
  const deduped = new Map<ServerConnection.Key, ServerConnection.Any>(
    input.props?.map((v) => [ServerConnection.key(v), v]) ?? [],
  )

  for (const value of input.stored) {
    const raw: ServerConnection.Http =
      typeof value === "string"
        ? {
            type: "http" as const,
            http: { url: value },
          }
        : "http" in value
          ? value
          : {
              type: "http",
              ...(value.requiresAuth === true ? { requiresAuth: true } : {}),
              http: {
                url: value.url,
                ...(value.username !== undefined ? { username: value.username } : {}),
                ...(value.password !== undefined ? { password: value.password } : {}),
              },
            }
    const conn = stripServerPassword(raw)
    const key = ServerConnection.key(conn)

    const existing = deduped.get(key)
    if (!existing) {
      deduped.set(key, conn)
      continue
    }
    const authToken =
      existing.type === "http" && existing.authToken !== undefined ? { authToken: existing.authToken } : {}
    const requiresAuth =
      (existing.type === "http" && existing.requiresAuth === true) || conn.requiresAuth === true
        ? { requiresAuth: true }
        : {}
    deduped.set(key, {
      ...existing,
      ...conn,
      ...authToken,
      ...requiresAuth,
      http: existing.http.password ? { ...conn.http, ...existing.http } : { ...existing.http, ...conn.http },
    })
  }

  if (input.sessionCredentials) {
    for (const [key, conn] of deduped) {
      const override = input.sessionCredentials[key]
      if (!override) continue
      const http: ServerConnection.HttpBase = { url: conn.http.url }
      if (override.username) http.username = override.username
      if (override.password) http.password = override.password
      if (conn.type === "http") {
        const next: ServerConnection.Http = { ...conn, http }
        delete next.authToken
        if (override.username || override.password) next.requiresAuth = true
        if (!override.username && !override.password) delete next.requiresAuth
        deduped.set(key, next)
        continue
      }
      deduped.set(key, { ...conn, http })
    }
  }

  return [...deduped.values()]
}

export namespace ServerConnection {
  type Base = { displayName?: string; label?: string }

  export type HttpBase = {
    url: string
    username?: string
    password?: string
  }

  // Regular web connections
  export type Http = {
    type: "http"
    http: HttpBase
    authToken?: boolean
    requiresAuth?: boolean
  } & Base

  export type Sidecar = {
    type: "sidecar"
    http: HttpBase
  } & (
    | // Regular desktop server
    { variant: "base" }
    // WSL server (windows only)
    | {
        variant: "wsl"
        distro: string
      }
  ) &
    Base

  // Remote server desktop can SSH into
  export type Ssh = {
    type: "ssh"
    host: string
    // SSH client exposes an HTTP server for the app to use as a proxy
    http: HttpBase
  } & Base

  export type Any =
    | Http
    // All these are desktop-only
    | (Sidecar | Ssh)

  export const key = (conn: Any): Key => {
    switch (conn.type) {
      case "http":
        return Key.make(conn.http.url)
      case "sidecar": {
        if (conn.variant === "wsl") return Key.make(`wsl:${conn.distro}`)
        return Key.make("sidecar")
      }
      case "ssh":
        return Key.make(`ssh:${conn.host}`)
    }
  }

  export type Key = string & { _brand: "Key" }
  export const Key = { make: (v: string) => v as Key }

  export const builtin = (conn: Any) => conn.type === "sidecar" && conn.variant === "base"
  export const local = (conn?: Any) =>
    !!conn && (builtin(conn) || (conn.type === "http" && isLocalHost(conn.http.url)))
}

export function nextServerAfterRemoval(
  servers: ServerConnection.Any[],
  removed: ServerConnection.Key,
  fallback: ServerConnection.Key,
) {
  const remaining = servers.filter((server) => ServerConnection.key(server) !== removed)
  const next = remaining.find((server) => ServerConnection.key(server) === fallback) ?? remaining[0]
  return next ? ServerConnection.key(next) : fallback
}

export const { use: useServer, provider: ServerProvider } = createSimpleContext({
  name: "Server",
  gate: true,
  init: (props: {
    defaultServer: ServerConnection.Key
    canonicalLocalServer?: ServerConnection.Key
    servers?: Array<ServerConnection.Any>
  }) => {
    const platform = usePlatform()
    const migratedUrls = new Set<string>()
    const cacheScopesV2 = new Set<string>()
    const legacyOpenKeys = new Set<string>()
    Persist.isolateServerCaches(platform, cacheScopesV2)

    function hasIsolatedCaches(key: ServerConnection.Key, rawKey?: ServerConnection.Key) {
      return (
        cacheScopesV2.has(key) ||
        cacheScopesV2.has(ServerScope.fromServerKey(key, props.canonicalLocalServer)) ||
        (!!rawKey &&
          rawKey !== key &&
          (cacheScopesV2.has(rawKey) ||
            cacheScopesV2.has(ServerScope.fromServerKey(rawKey, props.canonicalLocalServer))))
      )
    }

    function isolateServerCaches(key: ServerConnection.Key, rawKey?: ServerConnection.Key) {
      legacyOpenKeys.delete(key)
      legacyOpenKeys.delete(normalizedServerKey(key))
      cacheScopesV2.add(key)
      cacheScopesV2.add(ServerScope.fromServerKey(key, props.canonicalLocalServer))
      if (rawKey && rawKey !== key) {
        legacyOpenKeys.delete(rawKey)
        cacheScopesV2.add(rawKey)
        cacheScopesV2.add(ServerScope.fromServerKey(rawKey, props.canonicalLocalServer))
      }
    }

    const [store, setStore, _, ready] = persisted(
      {
        ...Persist.global("server", ["server.v3"]),
        migrate: (value) => {
          const next = stripPersistedServerPasswords(
            migrateCanonicalLocalServerState(value, props.canonicalLocalServer),
            (urls) => {
              for (const url of urls) {
                migratedUrls.add(url)
                migratedUrls.add(normalizedServerKey(url))
              }
            },
          )
          if (!isRecord(next) || !Array.isArray(next.list)) return next
          // Keep the marker outside the connection so removing credentials or the server cannot reset it.
          if (Array.isArray(next.cacheScopesV2)) {
            for (const scope of next.cacheScopesV2) {
              if (typeof scope === "string") cacheScopesV2.add(scope)
            }
          }
          const propsRequiresAuth = (key: ServerConnection.Key) =>
            props.servers?.some(
              (conn) => conn.type === "http" && normalizedServerKey(conn.http.url) === key && serverRequiresAuth(conn),
            ) ?? false

          if (Array.isArray(next.legacyOpenKeys)) {
            for (const url of next.legacyOpenKeys) {
              if (typeof url !== "string" || normalizeServerUrl(url) !== url) continue
              const key = ServerConnection.Key.make(url)
              if (!hasIsolatedCaches(key) && !propsRequiresAuth(key)) legacyOpenKeys.add(key)
            }
          }

          const openEntries: { key: ServerConnection.Key; rawKey: ServerConnection.Key }[] = []
          for (const entry of next.list) {
            const details = storedServerDetails(entry)
            if (!details) continue
            const rawKey = ServerConnection.Key.make(details.url)
            const normalized = normalizeServerUrl(details.url)
            const key = normalized ? ServerConnection.Key.make(normalized) : rawKey
            const wasMigrated = migratedUrls.has(rawKey) || migratedUrls.has(key)
            if (wasMigrated || propsRequiresAuth(key)) {
              isolateServerCaches(key, rawKey)
              continue
            }
            if (details.requiresAuth) {
              if (!legacyOpenKeys.has(key)) isolateServerCaches(key, rawKey)
              continue
            }
            if (normalized) openEntries.push({ key, rawKey })
          }
          // Resolve authenticated duplicates before trusting newly discovered open entries.
          for (const entry of openEntries) {
            if (!hasIsolatedCaches(entry.key, entry.rawKey)) legacyOpenKeys.add(entry.key)
          }
          return { ...next, cacheScopesV2: [...cacheScopesV2], legacyOpenKeys: [...legacyOpenKeys] }
        },
      },
      createStore({
        list: [] as StoredServer[],
        projects: {} as Record<string, StoredProject[]>,
        lastProject: {} as Record<string, string>,
        recentlyClosed: {} as Record<string, string[]>,
        cacheScopesV2: [] as string[],
        legacyOpenKeys: [] as string[],
      }),
    )

    // Keep explicitly entered server credentials strictly in memory for the current session.
    const [sessionCredentials, setSessionCredentials] = createStore<Record<string, SessionCredentials | undefined>>({})

    const url = (x: StoredServer) => (typeof x === "string" ? x : "type" in x ? x.http.url : x.url)

    const allServers = createMemo((): Array<ServerConnection.Any> => {
      return resolveServerList({ stored: store.list, props: props.servers, sessionCredentials })
    })

    const [state, setState] = createStore({
      active: props.defaultServer,
    })

    function setActive(input: ServerConnection.Key) {
      if (state.active !== input) setState("active", input)
    }

    function add(input: ServerConnection.Http) {
      const url_ = normalizeServerUrl(input.http.url)
      if (!url_) return
      const normalizedKey = ServerConnection.Key.make(url_)
      const override: SessionCredentials = {}
      if (input.http.username) override.username = input.http.username
      if (input.http.password) override.password = input.http.password
      return batch(() => {
        const existing = store.list.findIndex((x) => normalizedServerKey(url(x)) === normalizedKey)
        const existingUrl = existing === -1 ? undefined : url(store.list[existing])
        // The stored URL is the exact key for workspace caches and tabs.
        const storedUrl = existingUrl && normalizeServerUrl(existingUrl) === url_ ? existingUrl : url_
        const liveConn: ServerConnection.Http = {
          ...input,
          authToken: undefined,
          http: { ...input.http, url: storedUrl },
        }
        const persistedConn = stripServerPassword(liveConn)
        const key = ServerConnection.key(persistedConn)
        // A newly registered URL may have legacy caches from a connection deleted before migration.
        if (existing === -1 || (serverRequiresAuth(liveConn) && !legacyOpenKeys.has(normalizedKey))) {
          isolateServerCaches(normalizedKey, key)
        }
        const list = existing === -1 ? [...store.list, persistedConn] : store.list.with(existing, persistedConn)
        setStore({ list, cacheScopesV2: [...cacheScopesV2], legacyOpenKeys: [...legacyOpenKeys] })
        setSessionCredentials(key, reconcile(override))
        if (key !== normalizedKey) setSessionCredentials(normalizedKey, undefined)
        invalidateServerHealthCache(url_)
        if (storedUrl !== url_) invalidateServerHealthCache(storedUrl)
        setState("active", key)
        return liveConn
      })
    }

    function remove(key: ServerConnection.Key) {
      const servers = allServers()
      const nonHttp = servers.some((conn) => conn.type !== "http" && ServerConnection.key(conn) === key)
      const normalized = nonHttp ? key : normalizedServerKey(key)
      const matches = (conn: ServerConnection.Any) =>
        conn.type === "http" ? normalizedServerKey(conn.http.url) === normalized : ServerConnection.key(conn) === key
      const isStoredMatch = (entry: StoredServer) => normalizedServerKey(url(entry)) === normalized
      const requiresAuth =
        servers.some((conn) => matches(conn) && serverRequiresAuth(conn)) ||
        store.list.some((entry) => isStoredMatch(entry) && storedServerDetails(entry)?.requiresAuth)
      const rawKeys = new Set<ServerConnection.Key>()
      if (key !== normalized) rawKeys.add(key)
      const list = store.list.filter((entry) => {
        if (!isStoredMatch(entry)) return true
        const rawKey = ServerConnection.Key.make(url(entry))
        if (rawKey !== normalized) rawKeys.add(rawKey)
        return false
      })
      const activeRemoved =
        state.active === key || servers.some((conn) => ServerConnection.key(conn) === state.active && matches(conn))
      batch(() => {
        legacyOpenKeys.delete(normalized)
        if (requiresAuth) {
          if (rawKeys.size === 0) isolateServerCaches(normalized)
          for (const rawKey of rawKeys) isolateServerCaches(normalized, rawKey)
        }
        setStore({ list, cacheScopesV2: [...cacheScopesV2], legacyOpenKeys: [...legacyOpenKeys] })
        setSessionCredentials(normalized, undefined)
        for (const rawKey of rawKeys) setSessionCredentials(rawKey, undefined)
        invalidateServerHealthCache(normalized)
        for (const rawKey of rawKeys) invalidateServerHealthCache(rawKey)
        if (!activeRemoved) return
        const remaining = servers.filter((conn) => !matches(conn))
        setState("active", nextServerAfterRemoval(remaining, key, props.defaultServer))
      })
    }

    const isReady = Object.assign(
      createMemo(() => ready() && !!state.active),
      { promise: ready.promise },
    )

    const scope = (key = state.active) => ServerScope.fromServerKey(key, props.canonicalLocalServer)
    createEffect(() => {
      if (!ready() || migratedUrls.size === 0) return
      const urls = Array.from(migratedUrls)
      migratedUrls.clear()
      for (const migratedUrl of urls) {
        const serverScope = scope(ServerConnection.Key.make(migratedUrl))
        const directories: string[] = []
        for (const project of store.projects[serverScope] ?? []) directories.push(project.worktree)
        const last = store.lastProject[serverScope]
        if (last) directories.push(last)
        for (const closed of store.recentlyClosed[serverScope] ?? []) directories.push(closed)
        purgeMigratedServerCaches({ scope: serverScope, directories, platform })
      }
    })
    const projects = createServerProjects({ scope, store, setStore })
    const projectStores = new Map<ServerConnection.Key, ReturnType<typeof createServerProjects>>()
    const projectsForServer = (key: ServerConnection.Key) => {
      const existing = projectStores.get(key)
      if (existing) return existing
      const next = createServerProjects({ scope: () => scope(key), store, setStore })
      projectStores.set(key, next)
      return next
    }
    const current: Accessor<ServerConnection.Any | undefined> = createMemo(
      () => allServers().find((s) => ServerConnection.key(s) === state.active) ?? allServers()[0],
    )
    const isLocal = createMemo(() => ServerConnection.local(current()))

    return {
      ready: isReady,
      isLocal,
      get key() {
        return state.active
      },
      get name() {
        return serverName(current())
      },
      get list() {
        return allServers()
      },
      get current() {
        return current()
      },
      setActive,
      add,
      remove,
      scope,
      projects: {
        ...projects,
        forServer: projectsForServer,
      },
    }
  },
})

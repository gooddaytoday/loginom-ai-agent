import type { Session } from "@opencode-ai/sdk/v2/client"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { type Accessor, createMemo, createRenderEffect, onCleanup, untrack } from "solid-js"
import { createStore, produce, reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import { ServerConnection } from "./server"
import type { SessionTab, TabInfo } from "./tabs"
import { serverCredentialFingerprint, serverCredentialKey } from "@/utils/server-health"

type ServerAuthState = {
  auth: string
  authenticated: boolean
}

export function serverKeyFromTabInfoKey(key: string): ServerConnection.Key | undefined {
  // ServerConnection.Key can contain "\n" (e.g. "local\nhttp://localhost:4096"),
  // while session tab hrefs never contain "\n", so split on the last delimiter.
  const split = key.lastIndexOf("\n")
  if (split <= 0) return undefined
  return key.slice(0, split) as ServerConnection.Key
}

function sessionTabInfoKey(tab: SessionTab) {
  return `${tab.server}\n/server/${base64Encode(tab.server)}/session/${tab.sessionId}`
}

function deleteMatching(
  store: Store<Record<string, TabInfo>>,
  setStore: SetStoreFunction<Record<string, TabInfo>>,
  predicate: (key: string) => boolean,
) {
  const keys = Object.keys(store).filter(predicate)
  if (keys.length === 0) return
  setStore(
    produce((draft) => {
      for (const key of keys) {
        delete draft[key]
      }
    }),
  )
}

export function createTabInfoStore(input: {
  servers: Accessor<ServerConnection.Any[]>
  persistedInfo: [Store<Record<string, TabInfo>>, SetStoreFunction<Record<string, TabInfo>>, Accessor<boolean>]
  keyForTab?: (tab: SessionTab) => string
  onServerAuthChanged?: (serverKey: ServerConnection.Key) => void
}) {
  const [persistedInfo, setPersistedInfo, persistedReady] = input.persistedInfo
  const keyForTab = input.keyForTab ?? sessionTabInfoKey
  const [memoryInfo, setMemoryInfo] = createStore<Record<string, TabInfo>>({})
  const seenAuth = new Map<ServerConnection.Key, string>()

  const authMap = createMemo(() => {
    const map = new Map<ServerConnection.Key, ServerAuthState>()
    for (const conn of input.servers()) {
      map.set(ServerConnection.key(conn), {
        auth: serverCredentialKey(conn.http),
        authenticated: serverCredentialFingerprint(conn.http) !== "",
      })
    }
    return map
  })

  const clearServer = (serverKey: ServerConnection.Key) => {
    const matches = (key: string) => serverKeyFromTabInfoKey(key) === serverKey
    deleteMatching(memoryInfo, setMemoryInfo, matches)
    deleteMatching(persistedInfo, setPersistedInfo, matches)
  }

  const remove = (key: string) => {
    if (memoryInfo[key]) {
      setMemoryInfo(
        produce((draft) => {
          delete draft[key]
        }),
      )
    }
    if (persistedInfo[key]) {
      setPersistedInfo(
        produce((draft) => {
          delete draft[key]
        }),
      )
    }
  }

  const prune = (validKeys: Set<string>) => {
    const missing = (key: string) => !validKeys.has(key)
    deleteMatching(memoryInfo, setMemoryInfo, missing)
    deleteMatching(persistedInfo, setPersistedInfo, missing)
  }

  createRenderEffect(() => {
    const map = authMap()
    const ready = persistedReady()
    untrack(() => {
      for (const [serverKey, entry] of map) {
        const prev = seenAuth.get(serverKey)
        if (prev !== undefined && prev !== entry.auth) {
          clearServer(serverKey)
          input.onServerAuthChanged?.(serverKey)
        }
        if (ready && entry.authenticated) {
          deleteMatching(persistedInfo, setPersistedInfo, (key) => serverKeyFromTabInfoKey(key) === serverKey)
        }
        seenAuth.set(serverKey, entry.auth)
      }
      for (const serverKey of Array.from(seenAuth.keys())) {
        if (map.has(serverKey)) continue
        clearServer(serverKey)
        input.onServerAuthChanged?.(serverKey)
        seenAuth.delete(serverKey)
      }
    })
  })

  onCleanup(() => {
    setMemoryInfo(reconcile({}))
  })

  const readKey = (key: string): TabInfo | undefined => {
    const serverKey = serverKeyFromTabInfoKey(key)
    if (!serverKey) return undefined
    const entry = authMap().get(serverKey)
    if (!entry) return undefined
    return entry.authenticated ? memoryInfo[key] : persistedInfo[key]
  }

  const info = new Proxy({} as Record<string, TabInfo>, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined
      return readKey(prop)
    },
    has(_target, prop) {
      if (typeof prop !== "string") return false
      return readKey(prop) !== undefined
    },
    ownKeys() {
      const map = authMap()
      const keys = new Set<string>()
      for (const key of Object.keys(memoryInfo)) {
        const serverKey = serverKeyFromTabInfoKey(key)
        if (serverKey && map.get(serverKey)?.authenticated && memoryInfo[key] !== undefined) keys.add(key)
      }
      for (const key of Object.keys(persistedInfo)) {
        const serverKey = serverKeyFromTabInfoKey(key)
        const entry = serverKey ? map.get(serverKey) : undefined
        if (entry && !entry.authenticated && persistedInfo[key] !== undefined) keys.add(key)
      }
      return Array.from(keys)
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop !== "string") return undefined
      const value = readKey(prop)
      if (value === undefined) return undefined
      return { configurable: true, enumerable: true, value }
    },
  })

  const remember = (tab: SessionTab, session: Pick<Session, "title" | "directory">) => {
    const entry = authMap().get(tab.server)
    if (!entry) return
    const key = keyForTab(tab)
    const next = { title: session.title, directory: session.directory }
    const target = entry.authenticated ? memoryInfo : persistedInfo
    const setTarget = entry.authenticated ? setMemoryInfo : setPersistedInfo
    const current = target[key]
    if (current?.title === next.title && current?.directory === next.directory) return
    setTarget(key, next)
  }

  return { info, remember, remove, clearServer, prune }
}

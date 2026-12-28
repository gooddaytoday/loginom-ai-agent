import { describe, expect, test } from "bun:test"
import type { SyncStorage } from "@solid-primitives/storage"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import type { Session, SessionV2Info } from "@opencode-ai/sdk/v2/client"
import { createComponent, createRoot, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { createServerQueryClient, evictServerQueries } from "@/context/global"
import { createHomeSessionIndexCache } from "@/context/global-sync/home-session-index"
import type { Platform } from "@/context/platform"
import { ServerConnection } from "@/context/server"
import type { ServerSDK } from "@/context/server-sdk"
import { createServerSyncContext } from "@/context/server-sync"
import { createHomeSessionQueries } from "@/pages/home/home-session-queries"
import { ServerScope } from "@/utils/server-scope"

function makeMemoryStorage() {
  const map = new Map<string, string>()
  const storage: SyncStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size
    },
  }
  return storage
}

function makeFakeServerSdk(label: "a" | "b", scope: ServerScope, server: ServerConnection.Http) {
  const counts = {
    projects: 0,
    agents: 0,
    config: 0,
    path: 0,
    providers: 0,
    activeSessions: 0,
  }
  const project = {
    id: `proj-${label}`,
    worktree: "/repo",
    vcs: "git" as const,
    time: { created: label === "a" ? 1 : 2, updated: label === "a" ? 10 : 20 },
    sandboxes: [],
  }
  const client = {
    global: {
      config: {
        async get() {
          counts.config += 1
          return { data: { model: `model-${label}` } }
        },
        async update() {
          return { data: {} }
        },
      },
    },
    config: {
      async get() {
        return { data: { model: `model-${label}` } }
      },
    },
    provider: {
      async list() {
        counts.providers += 1
        return {
          data: {
            all: [{ id: `prov-${label}`, name: `Provider ${label.toUpperCase()}`, env: [], models: {} }],
            default: {},
            connected: [`prov-${label}`],
          },
        }
      },
    },
    path: {
      async get() {
        counts.path += 1
        return {
          data: {
            state: `/state/${label}`,
            config: `/config/${label}`,
            worktree: "/repo",
            directory: "/repo",
            home: `/home/${label}`,
          },
        }
      },
    },
    app: {
      async agents() {
        counts.agents += 1
        return {
          data: [{ name: `agent-${label}`, mode: "primary", permission: [], options: {} }],
        }
      },
    },
    session: {
      async status() {
        counts.activeSessions += 1
        return { data: { [`ses_${label}`]: { type: "busy" as const } } }
      },
      async get() {
        return { data: undefined }
      },
      async list() {
        return { data: [] }
      },
    },
    vcs: {
      async get() {
        return { data: { branch: "main", default_branch: "main" } }
      },
    },
    permission: {
      async list() {
        return { data: [] }
      },
    },
    question: {
      async list() {
        return { data: [] }
      },
    },
    command: {
      async list() {
        return { data: [] }
      },
    },
    mcp: {
      async status() {
        return { data: {} }
      },
    },
    lsp: {
      async status() {
        return { data: [] }
      },
    },
    v2: {
      reference: {
        async list() {
          return { data: { data: [] } }
        },
      },
    },
  }
  const api = {
    project: {
      async list() {
        counts.projects += 1
        return [project]
      },
      async current() {
        return project
      },
    },
    agent: {
      async list() {
        counts.agents += 1
        return { location: {}, data: [{ name: `agent-${label}`, mode: "primary", permission: [], options: {} }] }
      },
    },
    command: {
      async list() {
        return { location: {}, data: [] }
      },
    },
    mcp: {
      async list() {
        return { location: {}, data: [] }
      },
      resource: {
        async catalog() {
          return { location: {}, data: [] }
        },
      },
    },
    permission: {
      request: {
        async list() {
          return { location: {}, data: [] }
        },
      },
    },
    question: {
      request: {
        async list() {
          return { location: {}, data: [] }
        },
      },
    },
    reference: {
      async list() {
        return { location: {}, data: [] }
      },
    },
    session: {
      async active() {
        counts.activeSessions += 1
        return { [`ses_${label}`]: { type: "running" as const } }
      },
      async get(input: { sessionID: string }) {
        return {
          id: input.sessionID,
          projectID: project.id,
          agent: `agent-${label}`,
          model: { id: "model-1", providerID: `prov-${label}` },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1, updated: 1 },
          title: input.sessionID,
          location: { directory: "/repo" },
        }
      },
      async list() {
        return { location: {}, data: [], cursor: {} }
      },
    },
    message: {},
    vcs: {},
    provider: {
      async list() {
        return { location: {}, data: [] }
      },
    },
    model: {
      async list() {
        return { location: {}, data: [] }
      },
      async default() {
        return { location: {}, data: null }
      },
    },
  }
  const serverSDK = {
    server,
    scope,
    client,
    api,
    protocol: Promise.resolve("v1" as const),
    protocolKind: () => "v1" as const,
    createClient: () => client,
    event: {
      listen: () => () => undefined,
      start: async () => undefined,
    },
  }
  return { serverSDK: serverSDK as unknown as ServerSDK, counts }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("Timed out waiting for ServerSync condition")
}

describe("server sync auth isolation", () => {
  test("does not leak cached QueryClient data across credential changes A -> B for the same URL scope", async () => {
    const key = ServerConnection.Key.make("https://server.example.test")
    const scope = ServerScope.fromServerKey(key)
    const connA: ServerConnection.Http = {
      type: "http",
      http: { url: key, username: "user-a", password: "synthetic-password-A" },
    }
    const connB: ServerConnection.Http = {
      type: "http",
      http: { url: key, username: "user-b", password: "synthetic-password-B" },
    }
    const storage = makeMemoryStorage()
    const platform: Platform = {
      platform: "desktop",
      openDirectoryPickerDialog: async () => null,
      openExternal: () => undefined,
      restart: async () => undefined,
      notify: async () => undefined,
      storage: () => storage,
    }
    const translate = ((input: string) => input) as Parameters<typeof createServerSyncContext>[2] extends {
      translate?: infer T
    }
      ? NonNullable<T>
      : never
    const sharedOuterClient = new QueryClient({
      defaultOptions: {
        queries: {
          refetchOnReconnect: false,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
        },
      },
    })
    const host = document.createElement("div")
    document.body.append(host)

    let disposeOuter = () => {}
    try {
      const sdkA = makeFakeServerSdk("a", scope, connA)
      const sdkB = makeFakeServerSdk("b", scope, connB)

      let syncA!: ReturnType<typeof createServerSyncContext>
      let childA!: ReturnType<ReturnType<typeof createServerSyncContext>["child"]>[0]
      let queryClientA!: ReturnType<typeof createServerQueryClient>
      let disposeA = () => {}

      let syncB!: ReturnType<typeof createServerSyncContext>
      let childB!: ReturnType<ReturnType<typeof createServerSyncContext>["child"]>[0]
      let queryClientB!: ReturnType<typeof createServerQueryClient>
      let disposeB = () => {}

      disposeOuter = render(
        () =>
          createComponent(QueryClientProvider, {
            client: sharedOuterClient,
            get children() {
              const mountA = createRoot((dispose) => {
                disposeA = dispose
                queryClientA = createServerQueryClient()
                syncA = createServerSyncContext(sdkA.serverSDK, queryClientA, { platform, translate })
                childA = syncA.child("/repo", { bootstrap: true })[0]
              })
              void mountA
              return null
            },
          }),
        host,
      )

      await waitFor(
        () =>
          syncA.data.project.length === 1 &&
          childA.agent.length === 1 &&
          syncA.data.config.model === "model-a" &&
          syncA.data.path.home === "/home/a" &&
          syncA.session.data.session_status.ses_a !== undefined,
      )

      disposeA()
      expect(queryClientA.getQueryCache().getAll()).toEqual([])

      disposeOuter()
      disposeOuter = render(
        () =>
          createComponent(QueryClientProvider, {
            client: sharedOuterClient,
            get children() {
              createRoot((dispose) => {
                disposeB = dispose
                queryClientB = createServerQueryClient()
                syncB = createServerSyncContext(sdkB.serverSDK, queryClientB, { platform, translate })
                childB = syncB.child("/repo", { bootstrap: true })[0]
              })
              return null
            },
          }),
        host,
      )

      await waitFor(
        () =>
          syncB.data.project.length === 1 &&
          childB.agent.length === 1 &&
          syncB.data.config.model === "model-b" &&
          syncB.data.path.home === "/home/b" &&
          syncB.session.data.session_status.ses_b !== undefined,
      )

      expect(syncB.data.project.map((project) => project.id)).toEqual(["proj-b"])
      expect(childB.agent.map((agent) => agent.name)).toEqual(["agent-b"])
      expect(syncB.data.config.model).toBe("model-b")
      expect(syncB.data.path.home).toBe("/home/b")
      expect(syncB.session.data.session_status.ses_b).toBeDefined()
      expect(syncB.session.data.session_status.ses_a).toBeUndefined()
      expect(sdkB.counts.projects).toBeGreaterThanOrEqual(1)
      expect(sdkB.counts.agents).toBeGreaterThanOrEqual(1)
      expect(sdkB.counts.config).toBeGreaterThanOrEqual(1)
      expect(sdkB.counts.path).toBeGreaterThanOrEqual(1)
      expect(sdkB.counts.providers).toBeGreaterThanOrEqual(1)
      expect(sdkB.counts.activeSessions).toBeGreaterThanOrEqual(1)
      expect(sharedOuterClient.getQueryCache().getAll()).toEqual([])

      disposeB()
      expect(queryClientB.getQueryCache().getAll()).toEqual([])
    } finally {
      disposeOuter()
      host.remove()
    }
  })

  test("evictServerQueries removes only the switched server queries from a shared QueryClient", () => {
    const keyA = ServerConnection.Key.make("https://server-a.example.test")
    const scopeA = ServerScope.fromServerKey(keyA)
    const keyOther = ServerConnection.Key.make("https://server-b.example.test")
    const scopeOther = ServerScope.fromServerKey(keyOther)
    const client = new QueryClient()

    client.setQueryData([scopeA, "bootstrap"], 123)
    client.setQueryData([scopeA, "/repo", "agents"], ["agent-a"])
    client.setQueryData([scopeA, null, "providers"], { all: [] })
    client.setQueryData([scopeA, "activeSessions"], { ses_a: { type: "running" } })
    client.setQueryData(["home", "session-index", keyA], { sessions: ["ses_a"], eventSequence: 1 })
    client.setQueryData(["home", "session-events", keyA], { sequence: 1, entries: [] })

    client.setQueryData([scopeOther, "/other", "agents"], ["agent-other"])
    client.setQueryData(["home", "session-index", keyOther], { sessions: ["ses_other"], eventSequence: 2 })

    evictServerQueries(client, scopeA, keyA)

    expect(client.getQueryData([scopeA, "bootstrap"])).toBeUndefined()
    expect(client.getQueryData([scopeA, "/repo", "agents"])).toBeUndefined()
    expect(client.getQueryData([scopeA, null, "providers"])).toBeUndefined()
    expect(client.getQueryData([scopeA, "activeSessions"])).toBeUndefined()
    expect(client.getQueryData(["home", "session-index", keyA])).toBeUndefined()
    expect(client.getQueryData(["home", "session-events", keyA])).toBeUndefined()

    expect(client.getQueryData([scopeOther, "/other", "agents"])).toEqual(["agent-other"])
    expect(client.getQueryData(["home", "session-index", keyOther])).toEqual({
      sessions: ["ses_other"],
      eventSequence: 2,
    })
  })

  test("binds home-session queries to the server QueryClient for live updates, refetches, and auth switch A -> B", async () => {
    const key = ServerConnection.Key.make("https://server.example.test")
    const makeV2Session = (id: string, projectID: string): SessionV2Info =>
      ({
        id,
        projectID,
        agent: "build",
        model: { id: "model-1", providerID: "prov-1" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        title: id,
        location: { directory: "/repo" },
        time: { created: 1, updated: 1 },
      }) as SessionV2Info
    const makeLegacySession = (id: string, projectID: string): Session =>
      ({
        id,
        slug: id,
        projectID,
        directory: "/repo",
        title: id,
        version: "",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        agent: "build",
        model: { id: "model-1", providerID: "prov-1" },
        time: { created: 1, updated: 1 },
      }) as Session

    const sharedOuterClient = new QueryClient({
      defaultOptions: {
        queries: {
          refetchOnReconnect: false,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
        },
      },
    })
    const host = document.createElement("div")
    document.body.append(host)

    let disposeOuter = () => {}
    let disposeA = () => {}
    let disposeB = () => {}
    try {
      let queryClientA!: ReturnType<typeof createServerQueryClient>
      let homeSessionsA!: ReturnType<typeof createHomeSessionIndexCache>
      let queryClientB!: ReturnType<typeof createServerQueryClient>
      let homeSessionsB!: ReturnType<typeof createHomeSessionIndexCache>

      createRoot((dispose) => {
        disposeA = dispose
        queryClientA = createServerQueryClient()
        homeSessionsA = createHomeSessionIndexCache(queryClientA, key)
      })
      createRoot((dispose) => {
        disposeB = dispose
        queryClientB = createServerQueryClient()
        homeSessionsB = createHomeSessionIndexCache(queryClientB, key)
      })

      let listCallsA = 0
      let listCallsB = 0
      const ctxA = {
        sdk: {
          client: {
            v2: {
              session: {
                async list() {
                  listCallsA += 1
                  return { data: { data: [makeV2Session("ses_a1", "proj-a")], cursor: {} } }
                },
              },
            },
          },
        },
      }
      const ctxB = {
        sdk: {
          client: {
            v2: {
              session: {
                async list() {
                  listCallsB += 1
                  return { data: { data: [makeV2Session("ses_b1", "proj-b")], cursor: {} } }
                },
              },
            },
          },
        },
      }

      const [focusedSync, setFocusedSync] = createSignal({
        queryClient: queryClientA,
        homeSessions: homeSessionsA,
      })
      const [focusedContext, setFocusedContext] = createSignal<typeof ctxA | undefined>(ctxA)

      let homeQueries!: ReturnType<typeof createHomeSessionQueries>
      disposeOuter = render(
        () =>
          createComponent(QueryClientProvider, {
            client: sharedOuterClient,
            get children() {
              homeQueries = createHomeSessionQueries({ focusedSync, focusedContext })
              return null
            },
          }),
        host,
      )

      const currentIds = () => {
        const current = homeQueries()
        return current.cache.sessions(current.index.data, current.events.data).map((session) => session.id)
      }

      await waitFor(() => currentIds().includes("ses_a1"))
      expect(listCallsA).toBe(1)

      homeSessionsA.apply({
        type: "session.created",
        properties: { sessionID: "ses_a2", info: makeLegacySession("ses_a2", "proj-a") },
      })
      await waitFor(() => currentIds().includes("ses_a2"))
      expect(currentIds()).toEqual(["ses_a1", "ses_a2"])

      homeSessionsA.remove("ses_a1")
      await waitFor(() => !currentIds().includes("ses_a1"))
      expect(currentIds()).toEqual(["ses_a2"])

      homeSessionsA.refresh("server.connected")
      homeSessionsA.refresh("global.disposed")
      await waitFor(() => listCallsA >= 2)

      disposeA()
      expect(queryClientA.getQueryCache().getAll()).toEqual([])

      setFocusedSync({ queryClient: queryClientB, homeSessions: homeSessionsB })
      setFocusedContext(ctxB)

      await waitFor(() => currentIds().includes("ses_b1"))
      expect(currentIds()).toEqual(["ses_b1"])
      expect(listCallsB).toBe(1)

      homeSessionsB.apply({
        type: "session.created",
        properties: { sessionID: "ses_b2", info: makeLegacySession("ses_b2", "proj-b") },
      })
      await waitFor(() => currentIds().includes("ses_b2"))
      expect(currentIds()).toEqual(["ses_b1", "ses_b2"])
      expect(sharedOuterClient.getQueryCache().getAll()).toEqual([])
    } finally {
      disposeOuter()
      disposeA()
      disposeB()
      host.remove()
    }
  })
})

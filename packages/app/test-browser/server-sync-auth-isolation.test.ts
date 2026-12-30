import { describe, expect, spyOn, test } from "bun:test"
import { base64Encode } from "@opencode-ai/core/util/encode"
import type { SyncStorage } from "@solid-primitives/storage"
import { MemoryRouter, Route } from "@solidjs/router"
import { CancelledError, QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import type { Session, SessionV2Info } from "@opencode-ai/sdk/v2/client"
import { createComponent, createRoot, createSignal, getOwner, onCleanup } from "solid-js"
import { render } from "solid-js/web"
import { createEditServerDraft, resolveEditServerSubmission } from "@/components/dialog-select-server-state"
import { createFileController } from "@/context/file"
import { createServerContextRegistry, createServerQueryClient, evictServerQueries } from "@/context/global"
import { createHomeSessionIndexCache } from "@/context/global-sync/home-session-index"
import { currentRoute, type LayoutRoute } from "@/context/layout"
import type { Platform } from "@/context/platform"
import type { DirectorySDK } from "@/context/sdk"
import { ServerConnection, ServerProvider, useServer, type SessionCredentials } from "@/context/server"
import type { ServerSDK } from "@/context/server-sdk"
import { createServerSyncContext } from "@/context/server-sync"
import { createHomeSessionQueries } from "@/pages/home/home-session-queries"
import { getLegacyTerminalStorageKeys } from "@/context/terminal"
import { createTabInfoStore } from "@/context/tab-info"
import { tabKey, TabsProvider, useTabs, type SessionTab, type TabInfo } from "@/context/tabs"
import {
  createSessionTabLoader,
  createSessionTabRename,
  resolveTabFallbackTitle,
} from "@/components/titlebar-tab-strip"
import { Persist, persisted } from "@/utils/persist"
import { getTerminalHandoff, setTerminalHandoff } from "@/pages/session/handoff"
import {
  checkServerHealth,
  createServerHealthChecker,
  serverCredentialFingerprint,
  serverIdentityKey,
} from "@/utils/server-health"
import { createServerQuery } from "@/utils/server-query"
import { ServerScope } from "@/utils/server-scope"
import { createStore } from "solid-js/store"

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

  test("isolates session-vcs and session-open-file queries across A -> B with createServerQuery", async () => {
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
      let queryClientB!: ReturnType<typeof createServerQueryClient>
      createRoot((dispose) => {
        disposeA = dispose
        queryClientA = createServerQueryClient()
      })
      createRoot((dispose) => {
        disposeB = dispose
        queryClientB = createServerQueryClient()
      })

      const [account, setAccount] = createSignal<"a" | "b">("a")
      const [activeClient, setActiveClient] = createSignal<QueryClient>(queryClientA)

      let vcsQuery!: ReturnType<typeof createServerQuery<string[]>>
      let openFileQuery!: ReturnType<typeof createServerQuery<string[]>>

      disposeOuter = render(
        () =>
          createComponent(QueryClientProvider, {
            client: sharedOuterClient,
            get children() {
              vcsQuery = createServerQuery(
                () => {
                  const who = account()
                  return {
                    queryKey: ["session-vcs", "/repo", "main", "main", "git"] as const,
                    queryFn: async () => [`diff-${who}.ts`],
                  }
                },
                activeClient,
              )
              openFileQuery = createServerQuery(
                () => {
                  const who = account()
                  return {
                    queryKey: ["session-open-file", "workspace", "secret"] as const,
                    queryFn: async () => [`secret-${who}.ts`],
                  }
                },
                activeClient,
              )
              return null
            },
          }),
        host,
      )

      await waitFor(() => vcsQuery().data?.[0] === "diff-a.ts" && openFileQuery().data?.[0] === "secret-a.ts")

      disposeA()
      setAccount("b")
      setActiveClient(queryClientB)

      await waitFor(() => vcsQuery().data?.[0] === "diff-b.ts" && openFileQuery().data?.[0] === "secret-b.ts")
      expect(vcsQuery().data).toEqual(["diff-b.ts"])
      expect(openFileQuery().data).toEqual(["secret-b.ts"])
      expect(sharedOuterClient.getQueryCache().getAll()).toEqual([])
    } finally {
      disposeOuter()
      disposeA()
      disposeB()
      host.remove()
    }
  })

  test("handles CancelledError cleanly when disposing in-flight bootstrapDirectory and loadSessions", async () => {
    const key = ServerConnection.Key.make("https://cancel.example.test")
    const scope = ServerScope.fromServerKey(key)
    const connA: ServerConnection.Http = {
      type: "http",
      http: { url: key, username: "user-a", password: "synthetic-password-A" },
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

    let resolveProviders!: (value: { data: { all: []; default: Record<string, never>; connected: [] } }) => void
    let resolveSessions!: (value: { data: [] }) => void
    const sdkBundle = makeFakeServerSdk("a", scope, connA)
    const rawSdk = sdkBundle.serverSDK as unknown as {
      client: {
        provider: { list: () => Promise<unknown> }
        session: { list: () => Promise<unknown> }
      }
    }
    rawSdk.client.provider.list = () =>
      new Promise((resolve) => {
        resolveProviders = resolve as typeof resolveProviders
      })
    rawSdk.client.session.list = () =>
      new Promise((resolve) => {
        resolveSessions = resolve as typeof resolveSessions
      })

    const unhandled: unknown[] = []
    const onUnhandled = (event: PromiseRejectionEvent) => {
      unhandled.push(event.reason)
    }
    const onNodeUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    const errors: unknown[][] = []
    const originalConsoleError = console.error
    console.error = (...args: unknown[]) => {
      errors.push(args)
    }
    window.addEventListener("unhandledrejection", onUnhandled)
    process.on("unhandledRejection", onNodeUnhandled)

    let dispose = () => {}
    try {
      let sync!: ReturnType<typeof createServerSyncContext>
      createRoot((d) => {
        dispose = d
        const qc = createServerQueryClient()
        sync = createServerSyncContext(sdkBundle.serverSDK, qc, { platform, translate })
        sync.child("/repo", { bootstrap: true })
      })

      await new Promise((resolve) => setTimeout(resolve, 20))
      dispose()

      resolveProviders?.({ data: { all: [], default: {}, connected: [] } })
      resolveSessions?.({ data: [] })
      await new Promise((resolve) => setTimeout(resolve, 40))

      const cancelledErrors = errors.filter((args) =>
        args.some((arg) => String(arg).includes("CancelledError") || String(arg).includes("Failed to")),
      )
      expect(unhandled).toEqual([])
      expect(cancelledErrors).toEqual([])
      expect(document.body.textContent ?? "").not.toContain("toast.project.reloadFailed.title")
      expect(document.body.textContent ?? "").not.toContain("toast.session.listFailed.title")
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandled)
      process.off("unhandledRejection", onNodeUnhandled)
      console.error = originalConsoleError
    }
  })

  test("resets file cache, drops stale reads, and rebinds event listener when sdk changes on the same directory", async () => {
    const scope = ServerScope.fromServerKey(ServerConnection.Key.make("https://files.example.test"))
    const makeFileSdk = (label: "a" | "b") => {
      let listeners = new Set<
        (event: { details: { type: string; properties: { file: string; event: string } } }) => void
      >()
      let unsubscribed = 0
      const pendingReads = new Map<string, (content: string) => void>()
      const reads: string[] = []
      const sdk = {
        directory: "/repo",
        client: {
          file: {
            list: async () => ({
              data: [{ name: `${label}.ts`, path: `${label}.ts`, absolute: `/repo/${label}.ts`, type: "file" }],
            }),
            read: (input: { path: string }) => {
              reads.push(`${label}:${input.path}`)
              return new Promise<{ data: { type: "text"; content: string } }>((resolve) => {
                pendingReads.set(input.path, (content) => resolve({ data: { type: "text", content } }))
              })
            },
          },
        },
        event: {
          listen(fn: (event: { details: { type: string; properties: { file: string; event: string } } }) => void) {
            listeners.add(fn)
            return () => {
              unsubscribed += 1
              listeners.delete(fn)
            }
          },
        },
      }
      const serverSDK = {
        scope,
        api: {
          file: {
            find: async () => ({ data: [{ path: `${label}.ts` }] }),
          },
        },
      }
      return {
        sdk: sdk as unknown as DirectorySDK,
        serverSDK: serverSDK as unknown as ServerSDK,
        reads,
        pendingReads,
        get unsubscribed() {
          return unsubscribed
        },
        get listenerCount() {
          return listeners.size
        },
        emitFileEdit(file: string) {
          for (const fn of listeners) {
            fn({ details: { type: "file.watcher.updated", properties: { file, event: "change" } } })
          }
        },
      }
    }

    const sdkA = makeFileSdk("a")
    const sdkB = makeFileSdk("b")
    const [sdk, setSdk] = createSignal(sdkA.sdk)
    const [serverSDK, setServerSDK] = createSignal(sdkA.serverSDK)

    const noopView = {
      ready: () => true,
      all: () => [],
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
    const language = { t: (key: string) => key }
    const layout = { tabs: () => noopView }

    let dispose = () => {}
    try {
      let file!: ReturnType<typeof createFileController>
      createRoot((d) => {
        dispose = d
        file = createFileController({
          sdk,
          serverSDK,
          params: {},
          language: language as unknown as Parameters<typeof createFileController>[0]["language"],
          layout: layout as unknown as Parameters<typeof createFileController>[0]["layout"],
          platform,
        })
      })

      expect(sdkA.listenerCount).toBe(1)

      const loadA = file.load("app.ts")
      sdkA.pendingReads.get("app.ts")?.("content-A")
      await loadA
      expect(file.get("app.ts")?.content?.content).toBe("content-A")

      await file.tree.list("")
      expect(file.tree.children("").map((node) => node.path)).toEqual(["a.ts"])

      // Start an in-flight read on A that completes only after switching to B.
      const staleRead = file.load("stale.ts")

      setSdk(sdkB.sdk)
      setServerSDK(sdkB.serverSDK)
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(sdkA.unsubscribed).toBe(1)
      expect(sdkA.listenerCount).toBe(0)
      expect(sdkB.listenerCount).toBe(1)
      expect(file.get("app.ts")).toBeUndefined()
      expect(file.tree.children("")).toEqual([])

      sdkA.pendingReads.get("stale.ts")?.("stale-content-A")
      await staleRead
      expect(file.get("stale.ts")).toBeUndefined()

      await file.tree.list("")
      expect(file.tree.children("").map((node) => node.path)).toEqual(["b.ts"])

      const loadB = file.load("app.ts")
      sdkB.pendingReads.get("app.ts")?.("content-B")
      await loadB
      expect(file.get("app.ts")?.content?.content).toBe("content-B")

      // Events emitted by A must not reload B; events emitted by B must reload B.
      sdkA.emitFileEdit("app.ts")
      expect(sdkB.reads).toEqual(["b:app.ts"])
      sdkB.emitFileEdit("app.ts")
      expect(sdkB.reads).toEqual(["b:app.ts", "b:app.ts"])
      sdkB.pendingReads.get("app.ts")?.("content-B-updated")
    } finally {
      dispose()
    }
  })

  test("createServerContextRegistry disposes all remaining server roots when its owner unmounts", () => {
    const connA: ServerConnection.Http = {
      type: "http",
      http: { url: "https://one.example.test", username: "a", password: "synthetic-password-A" },
    }
    const connB: ServerConnection.Http = {
      type: "http",
      http: { url: "https://two.example.test", username: "b", password: "synthetic-password-B" },
    }
    const disposed: string[] = []

    let disposeOwner = () => {}
    createRoot((d) => {
      disposeOwner = d
      const owner = getOwner()
      const registry = createServerContextRegistry({
        owner,
        create: (conn) => {
          const id = ServerConnection.key(conn)
          onCleanup(() => disposed.push(id))
          return id
        },
      })
      registry.ensure(connA)
      registry.ensure(connB)
      expect(registry.size()).toBe(2)
      expect(disposed).toEqual([])
    })

    disposeOwner()
    expect(disposed.sort()).toEqual(["https://one.example.test", "https://two.example.test"])
  })

  test("keeps authenticated tab info in memory, clears on credential change, and purges stale persisted entries", () => {
    const authServer = ServerConnection.Key.make("https://auth-tab-info.example.test")
    const openServer = ServerConnection.Key.make("https://open-tab-info.example.test")
    const authTab: SessionTab = { type: "session", server: authServer, sessionId: "ses_secret" }
    const authKey = tabKey(authTab)
    const openTab: SessionTab = { type: "session", server: openServer, sessionId: "ses_open" }
    const openKey = tabKey(openTab)

    const [persistedInfo, setPersistedInfo] = createStore<Record<string, TabInfo>>({
      [authKey]: { title: "Stale Persisted A", directory: "/stale-a" },
      [openKey]: { title: "Open Persisted", directory: "/open" },
    })
    const [ready, setReady] = createSignal(false)
    const [servers, setServers] = createSignal<ServerConnection.Any[]>([
      {
        type: "http",
        http: { url: authServer, username: "user-a", password: "synthetic-password-A" },
      },
      {
        type: "http",
        http: { url: openServer },
      },
    ])
    const authChanges: ServerConnection.Key[] = []

    const { dispose, store } = createRoot((d) => ({
      dispose: d,
      store: createTabInfoStore({
        servers,
        persistedInfo: [persistedInfo, setPersistedInfo, ready],
        keyForTab: tabKey,
        onServerAuthChanged: (key) => authChanges.push(key),
      }),
    }))

    try {
      expect(store.info[authKey]).toBeUndefined()
      expect(store.info[openKey]).toEqual({ title: "Open Persisted", directory: "/open" })

      setReady(true)
      expect(persistedInfo[authKey]).toBeUndefined()
      expect(persistedInfo[openKey]).toEqual({ title: "Open Persisted", directory: "/open" })

      store.remember(authTab, { title: "Secret A", directory: "/secret-a" })
      expect(store.info[authKey]).toEqual({ title: "Secret A", directory: "/secret-a" })
      expect(persistedInfo[authKey]).toBeUndefined()

      setServers([
        {
          type: "http",
          http: { url: authServer, username: "user-b", password: "synthetic-password-B" },
        },
        {
          type: "http",
          http: { url: openServer },
        },
      ])
      expect(store.info[authKey]).toBeUndefined()
      expect(authChanges).toEqual([authServer])
      expect(store.info[openKey]).toEqual({ title: "Open Persisted", directory: "/open" })

      setServers([
        {
          type: "http",
          http: { url: authServer, username: "user-b", password: "synthetic-password-B" },
        },
        {
          type: "http",
          http: { url: openServer, username: "open-user", password: "synthetic-password-C" },
        },
      ])
      expect(store.info[openKey]).toBeUndefined()
      expect(persistedInfo[openKey]).toBeUndefined()
      expect(authChanges).toEqual([authServer, openServer])

      store.remember(authTab, { title: "Secret B", directory: "/secret-b" })
      expect(store.info[authKey]).toEqual({ title: "Secret B", directory: "/secret-b" })
    } finally {
      dispose()
    }
    expect(store.info[authKey]).toBeUndefined()
  })

  test("isolates tab titles and drops stale resolved sessions when credentials change A -> B", async () => {
    const serverKey = ServerConnection.Key.make("https://tabs.example.test")
    const tab: SessionTab = { type: "session", server: serverKey, sessionId: "ses_1" }
    const key = tabKey(tab)
    const connA: ServerConnection.Http = {
      type: "http",
      http: { url: "https://tabs.example.test", username: "user-a", password: "synthetic-password-A" },
    }
    const connB: ServerConnection.Http = {
      type: "http",
      http: { url: "https://tabs.example.test", username: "user-b", password: "synthetic-password-B" },
    }
    const sessionA = { id: "ses_1", title: "Secret Session A", directory: "/secret-a" } as Session

    const makeCtx = (label: "a" | "b") => ({
      sync: {
        session: {
          peek: () => (label === "a" ? sessionA : undefined),
          resolve: async () => {
            if (label === "a") return sessionA
            throw new Error("403 Forbidden")
          },
        },
      },
    })
    const ctxA = makeCtx("a")
    const ctxB = makeCtx("b")

    const [servers, setServers] = createSignal<ServerConnection.Any[]>([connA])
    const [activeCtx, setActiveCtx] = createSignal<ReturnType<typeof makeCtx> | undefined>(ctxA)
    const [persistedInfo, setPersistedInfo] = createStore<Record<string, TabInfo>>({})
    const [ready] = createSignal(true)

    let dispose = () => {}
    try {
      let tabInfo!: ReturnType<typeof createTabInfoStore>
      let loader!: ReturnType<typeof createSessionTabLoader>

      createRoot((d) => {
        dispose = d
        tabInfo = createTabInfoStore({
          servers,
          persistedInfo: [persistedInfo, setPersistedInfo, ready],
        })
        loader = createSessionTabLoader({
          serverCtx: activeCtx as unknown as Parameters<typeof createSessionTabLoader>[0]["serverCtx"],
          sessionId: () => tab.sessionId,
        })
      })

      await waitFor(() => loader.session()?.title === "Secret Session A")
      tabInfo.remember(tab, sessionA)
      expect(tabInfo.info[key]?.title).toBe("Secret Session A")
      expect(persistedInfo[key]).toBeUndefined()

      // Switch A -> B where B receives 403 Forbidden on session.resolve.
      setServers([connB])
      setActiveCtx(ctxB)

      expect(tabInfo.info[key]).toBeUndefined()
      expect(loader.session()).toBeUndefined()

      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(loader.session()).toBeUndefined()
      expect(loader.missingSession()).toBe(true)
      expect(tabInfo.info[key]).toBeUndefined()
    } finally {
      dispose()
    }
  })

  test("isolates authenticated vcs cache in memory and ignores late vcs.get() after dispose", async () => {
    const key = ServerConnection.Key.make("https://vcs.example.test")
    const scope = ServerScope.fromServerKey(key)
    const connA: ServerConnection.Http = {
      type: "http",
      http: { url: key, username: "user-a", password: "synthetic-password-A" },
    }
    const connB: ServerConnection.Http = {
      type: "http",
      http: { url: key, username: "user-b", password: "synthetic-password-B" },
    }
    const map = new Map<string, string>()
    const storage: SyncStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
      clear: () => map.clear(),
      key: (i) => Array.from(map.keys())[i] ?? null,
      get length() {
        return map.size
      },
    }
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

    let resolveLateVcs!: (value: { data: { branch: string; default_branch: string } }) => void
    const sdkA = makeFakeServerSdk("a", scope, connA)
    const rawSdkA = sdkA.serverSDK as unknown as {
      client: { vcs: { get: () => Promise<{ data: { branch: string; default_branch: string } }> } }
    }
    rawSdkA.client.vcs.get = () =>
      new Promise((resolve) => {
        resolveLateVcs = resolve
      })

    const sdkB = makeFakeServerSdk("b", scope, connB)
    const rawSdkB = sdkB.serverSDK as unknown as {
      client: { vcs: { get: () => Promise<{ data: { branch: string; default_branch: string } }> } }
    }
    rawSdkB.client.vcs.get = async () => ({ data: { branch: "branch-b", default_branch: "main" } })

    expect(serverCredentialFingerprint(connA.http)).not.toBe("")

    let childA!: ReturnType<ReturnType<typeof createServerSyncContext>["child"]>[0]
    let disposeA = () => {}
    createRoot((d) => {
      disposeA = d
      const qc = createServerQueryClient()
      const syncA = createServerSyncContext(sdkA.serverSDK, qc, { platform, translate })
      childA = syncA.child("/repo", { bootstrap: true })[0]
    })

    await new Promise((resolve) => setTimeout(resolve, 40))
    disposeA()

    // Late vcs.get() from A resolves after disposeA().
    resolveLateVcs({ data: { branch: "secret-branch-a", default_branch: "main" } })
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(childA.vcs?.branch).toBeUndefined()
    expect(Array.from(map.entries()).filter(([k]) => k.includes("vcs"))).toEqual([])
    expect(Array.from(map.values()).join("\n")).not.toContain("secret-branch-a")

    let childB!: ReturnType<ReturnType<typeof createServerSyncContext>["child"]>[0]
    let disposeB = () => {}
    createRoot((d) => {
      disposeB = d
      const qc = createServerQueryClient()
      const syncB = createServerSyncContext(sdkB.serverSDK, qc, { platform, translate })
      childB = syncB.child("/repo", { bootstrap: true })[0]
    })
    try {
      expect(childB.vcs?.branch).toBeUndefined()
      await waitFor(() => childB.vcs?.branch === "branch-b")
      expect(Array.from(map.values()).join("\n")).not.toContain("branch-b")
    } finally {
      disposeB()
    }
  })

  test("guards waitForPaint bootstrap, post-dispose loadSessions, and late 401 rejections without toasts", async () => {
    const key = ServerConnection.Key.make("https://post-dispose.example.test")
    const scope = ServerScope.fromServerKey(key)
    const connA: ServerConnection.Http = {
      type: "http",
      http: { url: key, username: "user-a", password: "synthetic-password-A" },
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

    let listCallsAfterDispose = 0
    let disposed = false
    const sdkA = makeFakeServerSdk("a", scope, connA)
    const rawSdkA = sdkA.serverSDK as unknown as {
      client: { session: { list: () => Promise<{ data: [] }> } }
    }
    rawSdkA.client.session.list = async () => {
      if (disposed) listCallsAfterDispose += 1
      return { data: [] }
    }

    const unhandled: unknown[] = []
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(event.reason)
    const onNodeUnhandled = (reason: unknown) => unhandled.push(reason)
    const errors: unknown[][] = []
    const originalConsoleError = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    window.addEventListener("unhandledrejection", onUnhandled)
    process.on("unhandledRejection", onNodeUnhandled)

    try {
      let syncA!: ReturnType<typeof createServerSyncContext>
      let disposeA = () => {}
      createRoot((d) => {
        disposeA = d
        const qc = createServerQueryClient()
        syncA = createServerSyncContext(sdkA.serverSDK, qc, { platform, translate })
        syncA.child("/repo", { bootstrap: true })
      })

      // Dispose immediately before waitForPaint() fires.
      disposed = true
      disposeA()
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(listCallsAfterDispose).toBe(0)

      // Calling loadSessions after dispose must be a no-op.
      await syncA.project.loadSessions("/repo")
      expect(listCallsAfterDispose).toBe(0)

      // Late non-CancelledError rejection from an in-flight loadSessions must not toast or log after dispose.
      let rejectSessions!: (reason: Error) => void
      const sdkLate = makeFakeServerSdk("a", scope, connA)
      const rawSdkLate = sdkLate.serverSDK as unknown as {
        client: { session: { list: () => Promise<{ data: [] }> } }
      }
      rawSdkLate.client.session.list = () =>
        new Promise((_resolve, reject) => {
          rejectSessions = reject
        })

      let syncLate!: ReturnType<typeof createServerSyncContext>
      let disposeLate = () => {}
      createRoot((d) => {
        disposeLate = d
        const qc = createServerQueryClient()
        syncLate = createServerSyncContext(sdkLate.serverSDK, qc, { platform, translate })
        void syncLate.project.loadSessions("/repo")
      })

      await new Promise((resolve) => setTimeout(resolve, 10))
      disposeLate()
      rejectSessions(new Error("401 Unauthorized"))
      await new Promise((resolve) => setTimeout(resolve, 40))

      expect(unhandled).toEqual([])
      expect(errors.filter((args) => args.some((arg) => String(arg).includes("Failed to load sessions")))).toEqual([])
      expect(document.body.textContent ?? "").not.toContain("toast.session.listFailed.title")
      expect(document.body.textContent ?? "").not.toContain("toast.project.reloadFailed.title")
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandled)
      process.off("unhandledRejection", onNodeUnhandled)
      console.error = originalConsoleError
    }
  })

  test("after restart restores open-connection caches and excludes pre-migration caches", async () => {
    const url = ServerConnection.Key.make("https://migrated.example.test")
    const remote = ServerConnection.Key.make("https://remote.example.test")
    const open = ServerConnection.Key.make("https://open.example.test")
    const other = ServerScope.fromServerKey(ServerConnection.Key.make("https://other.example.test"))
    const stores = new Map<string, SyncStorage>()
    const storage = (name = "default.dat") => {
      const existing = stores.get(name)
      if (existing) return existing
      const next = makeMemoryStorage()
      stores.set(name, next)
      return next
    }
    const server = Persist.global("server")
    storage(server.storage).setItem(
      server.key,
      JSON.stringify({ list: [url, remote].map((url) => ({ url, password: "synthetic-only" })) }),
    )
    const terminal = Persist.serverWorkspace(ServerScope.fromServerKey(remote), "dir", "terminal")
    storage(terminal.storage).setItem(terminal.key, '{"value":"old title"}')
    const hidden = Persist.serverWorkspace(ServerScope.local, "/hidden", "vcs")
    const untouched = Persist.serverWorkspace(other, "/hidden", "vcs")
    const openScope = ServerScope.fromServerKey(open)
    const openVcs = Persist.serverWorkspace(openScope, "/repo", "vcs")
    const openTerminal = Persist.serverWorkspace(openScope, "dir", "terminal")
    storage(hidden.storage).setItem(hidden.key, '{"value":"old branch"}')
    storage(untouched.storage).setItem(untouched.key, '{"value":"other branch"}')
    storage().setItem("vcs.v1", '{"value":"legacy branch"}')
    storage().setItem("dir/terminal/ses_1.v1", '{"value":"legacy title"}')
    const launch = async (first: boolean) => {
      const platform: Platform = {
        platform: "desktop",
        openDirectoryPickerDialog: async () => null,
        openExternal: () => undefined,
        restart: async () => undefined,
        notify: async () => undefined,
        storage,
      }
      // Other browser suites replace usePlatform. Bind both the provider and cache reads to this profile.
      using profile = spyOn(await import("@/context/platform"), "usePlatform").mockReturnValue(platform)
      const started = Promise.withResolvers<ReturnType<typeof useServer>>()
      const dispose = render(
        () =>
          createComponent(ServerProvider, {
            defaultServer: url,
            canonicalLocalServer: url,
            get children() {
              started.resolve(useServer())
              return null
            },
          }),
        document.createElement("div"),
      )
      try {
        const app = await started.promise
        if (first) {
          app.add({ type: "http", http: { url: open } })
          await createRoot(async (dispose) => {
            const [, setVcs, vcsReady] = persisted(openVcs, createStore({ value: "" }), platform)
            const [, setTerminal, terminalReady] = persisted(openTerminal, createStore({ value: "" }), platform)
            await Promise.all([vcsReady, terminalReady])
            setVcs("value", "open branch")
            setTerminal("value", "open terminal")
            dispose()
          })
          app.add({ type: "http", http: { url: open, password: "synthetic-only" } })
          app.add({ type: "http", http: { url: remote } })
          app.add({ type: "http", http: { url } })
        }
        expect(app.current).toEqual({ type: "http", http: { url } })
        const read = async (target: ReturnType<typeof Persist.serverWorkspace>) => {
          return createRoot(async (dispose) => {
            const [data, , init] = persisted(target, createStore({ value: "" }), platform)
            await init
            dispose()
            return data.value
          })
        }
        const scope = app.scope()
        if (!first) {
          app.add({ type: "http", http: { url: open } })
          expect(await Promise.all([read(openVcs), read(openTerminal)])).toEqual(["open branch", "open terminal"])
        }
        return await Promise.all([
          read(hidden),
          read(terminal),
          read(Persist.serverWorkspace(scope, "/another", "vcs", ["vcs.v1"])),
          read(Persist.serverWorkspace(scope, "dir", "terminal", getLegacyTerminalStorageKeys("dir", "ses_1"))),
          read(untouched),
        ])
      } finally {
        dispose()
      }
    }
    const initial = await launch(true)
    const restarted = await launch(false)
    expect([initial, restarted]).toEqual(Array(2).fill(["", "", "", "", "other branch"]))
  })

  describe("trailing-slash server caches", () => {
    const url = ServerConnection.Key.make("https://legacy-open.example.test")
    const raw = ServerConnection.Key.make(`${url}/`)
    const tab: SessionTab = { type: "session", server: raw, sessionId: "ses_legacy" }

    function profile(list: unknown[]) {
      const stores = new Map<string, SyncStorage>()
      const storage = (name = "default.dat") => {
        const existing = stores.get(name)
        if (existing) return existing
        const next = makeMemoryStorage()
        stores.set(name, next)
        return next
      }
      const server = Persist.global("server")
      storage(server.storage).setItem(server.key, JSON.stringify({ list }))
      const state = () => JSON.parse(storage(server.storage).getItem(server.key) ?? "{}")
      storage(server.storage).setItem(Persist.window("tabs").key, JSON.stringify([tab]))
      const platform: Platform = {
        platform: "desktop",
        openDirectoryPickerDialog: async () => null,
        openExternal: () => undefined,
        restart: async () => undefined,
        notify: async () => undefined,
        storage,
      }

      const launch = async (
        run: (app: ReturnType<typeof useServer>, tabs: ReturnType<typeof useTabs>) => Promise<void> | void,
      ) => {
        using platformSpy = spyOn(await import("@/context/platform"), "usePlatform").mockReturnValue(platform)
        const started = Promise.withResolvers<[ReturnType<typeof useServer>, ReturnType<typeof useTabs>]>()
        const dispose = render(
          () =>
            createComponent(ServerProvider, {
              defaultServer: raw,
              canonicalLocalServer: ServerConnection.Key.make("http://127.0.0.1:4096"),
              get children() {
                return createComponent(MemoryRouter, {
                  get children() {
                    return createComponent(Route, {
                      path: "/",
                      component: () =>
                        createComponent(TabsProvider, {
                          get children() {
                            started.resolve([useServer(), useTabs()])
                            return null
                          },
                        }),
                    })
                  },
                })
              },
            }),
          document.createElement("div"),
        )
        try {
          const [app, tabs] = await started.promise
          await Promise.all([tabs.ready.promise, tabs.recentReady.promise])
          await run(app, tabs)
        } finally {
          dispose()
        }
      }

      const caches = (scope: ServerScope) => [
        {
          target: Persist.serverWorkspace(scope, "/repo", "vcs"),
          initial: {},
          legacy: { value: { branch: "legacy branch" } },
        },
        {
          target: Persist.serverWorkspace(scope, base64Encode("/repo"), "terminal"),
          initial: { all: [] },
          legacy: { active: "pty_legacy", all: [{ id: "pty_legacy", title: "legacy terminal", titleNumber: 1 }] },
        },
      ]

      const seedCaches = (keys: ServerConnection.Key[]) => {
        for (const key of keys) {
          for (const { target, legacy } of caches(ServerScope.fromServerKey(key))) {
            storage(target.storage).setItem(target.key, JSON.stringify(legacy))
          }
        }
      }

      const expectCaches = async (scope: ServerScope, isolated: boolean) => {
        for (const { target, initial, legacy } of caches(scope)) {
          using reads = spyOn(storage(target.storage), "getItem")
          await createRoot(async (dispose) => {
            try {
              const [cache, , ready] = persisted(target, createStore(structuredClone(initial)), platform)
              await ready
              expect(cache).toEqual(isolated ? initial : legacy)
              expect(reads).toHaveBeenCalledWith(isolated ? `${target.key}:v2` : target.key)
              if (isolated) expect(reads).not.toHaveBeenCalledWith(target.key)
            } finally {
              dispose()
            }
          })
        }
      }
      const expectIsolated = async (keys: ServerConnection.Key[]) => {
        for (const key of keys) await expectCaches(ServerScope.fromServerKey(key), true)
      }
      return { launch, seedCaches, expectCaches, expectIsolated, state }
    }

    test.each([url, raw])(
      "keeps the existing remote key, tab and caches when adding a password via %s",
      async (input) => {
        const { launch, seedCaches, expectCaches, state } = profile([raw])
        seedCaches([raw])
        const http = { url: raw, username: "test-user", password: "synthetic-only" }
        await launch((app, tabs) => {
          expect(tabs.store).toEqual([tab])
          const connection = app.add({ type: "http", http: { ...http, url: input } })
          expect(tabs.store).toEqual([tab])
          expect(app.key).toBe(raw)
          expect(app.list).toEqual([{ type: "http", http, requiresAuth: true }])
          expect(connection?.http).toEqual(http)
          expect(state().list).toEqual([
            { type: "http", http: { url: raw, username: http.username }, requiresAuth: true },
          ])
        })
        await launch(async (app, tabs) => {
          expect(app.current?.http.password).toBeUndefined()
          app.add({ type: "http", http: { url: input } })
          expect(app.current).toEqual({ type: "http", http: { url: raw } })
          expect(tabs.store).toEqual([tab])
          await expectCaches(app.scope(), false)
        })
      },
    )

    test.each([url, raw])("isolates both remote cache scopes on removal and re-add via %s", async (input) => {
      const { launch, seedCaches, expectCaches, expectIsolated, state } = profile([{ url: raw }])
      seedCaches([raw, url])
      await launch(async (app) => {
        app.add({ type: "http", http: { url: input, password: "synthetic-only" } })
        app.remove(url)
        expect(app.list).toEqual([])
        expect(state().cacheScopesV2).toEqual(expect.arrayContaining([url, raw]))
        await expectIsolated([raw, url])
      })
      await launch(async (app) => {
        app.add({ type: "http", http: { url: input } })
        expect(app.key).toBe(url)
        await expectCaches(app.scope(), true)
        await expectIsolated([raw])
      })
    })

    test("keeps active session credentials when renaming a server stored with a trailing slash", async () => {
      const { launch, state } = profile([raw])
      const username = "test-user"
      const password = "synthetic-only"
      const displayName = "Renamed server"
      await launch(async (app, tabs) => {
        app.add({ type: "http", http: { url, username, password } })
        const original = app.current
        if (original?.type !== "http") throw new Error("Expected an active HTTP server")
        expect(original.http).toEqual({ url: raw, username, password })

        const draft = { ...createEditServerDraft(original, true), name: displayName }
        const submission = resolveEditServerSubmission(draft, original)
        if (!submission) throw new Error("Expected an edit submission")
        expect(submission.changed).toBe(true)
        const http = { url: submission.normalized, username: submission.username, password: submission.password }
        const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
          if (headers.get("authorization") !== `Basic ${btoa(`${username}:${password}`)}`) {
            return new Response(undefined, { status: 401 })
          }
          return Response.json({ healthy: true, version: "test" })
        }) as typeof fetch
        expect(await checkServerHealth(http, fetcher, { retryCount: 0 })).toEqual({ healthy: true, version: "test" })

        app.add({ type: "http", displayName: submission.name, http })
        expect(app.key).toBe(raw)
        expect(app.current).toEqual({
          type: "http",
          displayName,
          http: { url: raw, username, password },
          requiresAuth: true,
        })
        expect(tabs.store).toEqual([tab])
        expect(state().list).toEqual([{ type: "http", displayName, http: { url: raw, username }, requiresAuth: true }])
      })
    })

    test("invalidates health checks for the normalized URL and all raw keys on removal", async () => {
      const storedRaw = ServerConnection.Key.make(`${raw}/`)
      const { launch } = profile([storedRaw])
      const check = createServerHealthChecker(globalThis.fetch, {
        check: async () => ({ healthy: true }),
      })
      await launch(async (app) => {
        const addresses = [url, raw, storedRaw]
        const cached = addresses.map((url) => check({ url }))
        addresses.forEach((url, index) => expect(check({ url })).toBe(cached[index]))

        app.remove(raw)
        expect(app.list).toEqual([])
        const refreshed = addresses.map((url) => check({ url }))
        await Promise.all([...cached, ...refreshed])

        addresses.forEach((url, index) => expect(refreshed[index]).not.toBe(cached[index]))
      })
    })

    test.each([
      { url: raw, password: "synthetic-only" },
      { type: "http", http: { url: raw }, requiresAuth: true, sessionAuthOnly: true },
    ])("keeps authenticated trailing-slash remote caches isolated after updating credentials (%#)", async (stored) => {
      const { launch, seedCaches, expectIsolated, state } = profile([stored])
      seedCaches([raw, url])
      await launch(async (app) => {
        expect(app.current).toEqual({ type: "http", http: { url: raw }, requiresAuth: true })
        await expectIsolated([raw, url])
        app.add({ type: "http", http: { url, password: "synthetic-only" } })
        await expectIsolated([raw, url])
      })
      await launch(async (app) => {
        expect(app.current).toEqual({ type: "http", http: { url: raw }, requiresAuth: true })
        expect(state().cacheScopesV2).toEqual(expect.arrayContaining([url, raw]))
        await expectIsolated([raw, url])
      })
    })

    test("clears raw and normalized session credentials and isolates removed scopes", async () => {
      const storedRaw = ServerConnection.Key.make(`${raw}/`)
      const { launch, seedCaches, expectIsolated } = profile([{ url }, { url: storedRaw }])
      seedCaches([raw, storedRaw, url])
      using stores = spyOn(await import("solid-js/store"), "createStore")
      await launch(async (app) => {
        app.add({ type: "http", http: { url, password: "synthetic-only" } })
        // The first stored match uses the normalized URL. Seed the other variants in the session store.
        const credentials = stores.mock.results
          .filter((result) => result.type === "return")
          .map(
            (result) => result.value as ReturnType<typeof createStore<Record<string, SessionCredentials | undefined>>>,
          )
          .find(([store]) => store[url]?.password === "synthetic-only")
        expect(credentials).toBeDefined()
        const [session, setSession] = credentials!
        setSession(raw, { password: "synthetic-only" })
        setSession(storedRaw, { password: "synthetic-only" })
        app.remove(raw)
        expect(app.list).toEqual([])
        expect([session[url], session[raw], session[storedRaw]]).toEqual([undefined, undefined, undefined])
        await expectIsolated([raw, storedRaw, url])
      })
      await launch(() => expectIsolated([raw, storedRaw, url]))
    })
  })

  test.each([
    { scenario: "object with password only" },
    { scenario: "string with username and password", asString: true, username: "test-user" },
    { scenario: "typed HTTP entry", typed: true },
    { scenario: "removed while authenticated", removed: true },
    { scenario: "already isolated local scope", isolated: true },
    { scenario: "authenticated startup connection", startupAuth: true },
  ])(
    "reopens a pre-upgrade open server after temporary auth ($scenario)",
    async ({ asString, username, typed, removed, isolated, startupAuth }) => {
      const url = ServerConnection.Key.make("https://legacy-open.example.test")
      const storedKey = asString ? ServerConnection.Key.make(`${url}/`) : url
      const directory = "/repo"
      const terminalDir = base64Encode(directory)
      const vcs = Persist.serverWorkspace(ServerScope.local, directory, "vcs", ["vcs.v1"])
      const terminal = Persist.serverWorkspace(
        ServerScope.local,
        terminalDir,
        "terminal",
        getLegacyTerminalStorageKeys(terminalDir),
      )
      const stores = new Map<string, SyncStorage>()
      const storage = (name = "default.dat") => {
        const existing = stores.get(name)
        if (existing) return existing
        const next = makeMemoryStorage()
        stores.set(name, next)
        return next
      }
      const server = Persist.global("server")
      const stored = asString ? storedKey : typed ? { type: "http", http: { url } } : { url }
      storage(server.storage).setItem(
        server.key,
        JSON.stringify({
          list: [stored],
          ...(isolated ? { legacyOpenKeys: [url], cacheScopesV2: [ServerScope.local] } : {}),
        }),
      )
      const branch = { branch: "legacy branch" }
      const terminalState = {
        active: "pty_legacy",
        all: [{ id: "pty_legacy", title: "legacy terminal", titleNumber: 1 }],
      }
      storage(vcs.storage).setItem(vcs.key, JSON.stringify({ value: branch }))
      storage(terminal.storage).setItem(terminal.key, JSON.stringify(terminalState))

      const launch = async (
        run: (app: ReturnType<typeof useServer>, platform: Platform) => Promise<void> | void,
        servers?: ServerConnection.Http[],
      ) => {
        const platform: Platform = {
          platform: "desktop",
          openDirectoryPickerDialog: async () => null,
          openExternal: () => undefined,
          restart: async () => undefined,
          notify: async () => undefined,
          storage,
        }
        using profile = spyOn(await import("@/context/platform"), "usePlatform").mockReturnValue(platform)
        const started = Promise.withResolvers<ReturnType<typeof useServer>>()
        const dispose = render(
          () =>
            createComponent(ServerProvider, {
              defaultServer: storedKey,
              canonicalLocalServer: storedKey,
              servers,
              get children() {
                started.resolve(useServer())
                return null
              },
            }),
          document.createElement("div"),
        )
        try {
          await run(await started.promise, platform)
        } finally {
          dispose()
        }
      }

      await launch((app) => {
        expect(app.current?.http.password).toBeUndefined()
        app.add({ type: "http", http: { url, username, password: "synthetic-only" } })
        expect(app.current?.http.password).toBe("synthetic-only")
        if (removed) {
          app.remove(ServerConnection.Key.make(`${url}/`))
          expect(app.current).toBeUndefined()
        }
      })
      const startup: ServerConnection.Http[] = startupAuth
        ? [{ type: "http", http: { url: `${url}/`, username: "test-user" } }]
        : []
      const shouldIsolate = isolated || removed || startupAuth
      await launch(async (app, platform) => {
        const state = JSON.parse(storage(server.storage).getItem(server.key) ?? "{}")
        expect(state.legacyOpenKeys).toEqual(shouldIsolate ? [] : [url])
        expect(app.current?.http.password).toBeUndefined()
        app.add({ type: "http", http: { url } })
        expect(app.current).toEqual({ type: "http", http: { url: storedKey } })
        using vcsReads = spyOn(storage(vcs.storage), "getItem")
        using terminalReads = spyOn(storage(terminal.storage), "getItem")
        await createRoot(async (dispose) => {
          try {
            const [vcsCache, , vcsReady] = persisted(vcs, createStore<{ value?: typeof branch }>({}), platform)
            const [terminalCache, , terminalReady] = persisted(
              terminal,
              createStore<{ all: typeof terminalState.all; active?: string }>({ all: [] }),
              platform,
            )
            await Promise.all([vcsReady, terminalReady])
            if (shouldIsolate) {
              expect({ vcs: vcsCache.value, terminal: terminalCache }).toEqual({
                vcs: undefined,
                terminal: { all: [] },
              })
              expect(vcsReads).toHaveBeenCalledWith(`${vcs.key}:v2`)
              expect(vcsReads).not.toHaveBeenCalledWith(vcs.key)
              expect(terminalReads).toHaveBeenCalledWith(`${terminal.key}:v2`)
              expect(terminalReads).not.toHaveBeenCalledWith(terminal.key)
              return
            }
            expect({ vcs: vcsCache.value, terminal: terminalCache }).toEqual({ vcs: branch, terminal: terminalState })
          } finally {
            dispose()
          }
        })
      }, startup)
    },
  )

  test.each(["re-added", "previously re-added"] as const)(
    "does not restore legacy caches of a removed authenticated server (%s)",
    async (scenario) => {
      const url = ServerConnection.Key.make("https://removed.example.test")
      const directory = "/repo"
      const terminalDir = base64Encode(directory)
      const vcs = Persist.serverWorkspace(ServerScope.local, directory, "vcs", ["vcs.v1"])
      const terminal = Persist.serverWorkspace(
        ServerScope.local,
        terminalDir,
        "terminal",
        getLegacyTerminalStorageKeys(terminalDir, "ses_1"),
      )
      const stores = new Map<string, SyncStorage>()
      const storage = (name = "default.dat") => {
        const existing = stores.get(name)
        if (existing) return existing
        const next = makeMemoryStorage()
        stores.set(name, next)
        return next
      }
      const server = Persist.global("server")
      const list =
        scenario === "re-added" ? [] : [{ type: "http", http: { url }, requiresAuth: true, sessionAuthOnly: true }]
      // The old app deleted the connection record and left the workspace caches behind.
      storage(server.storage).setItem(server.key, JSON.stringify({ list }))
      storage(vcs.storage).setItem(vcs.key, '{"value":"old branch"}')
      storage(terminal.storage).setItem(terminal.key, '{"value":"old title"}')

      const launch = async (run: (app: ReturnType<typeof useServer>, platform: Platform) => Promise<void> | void) => {
        const platform: Platform = {
          platform: "desktop",
          openDirectoryPickerDialog: async () => null,
          openExternal: () => undefined,
          restart: async () => undefined,
          notify: async () => undefined,
          storage,
        }
        using profile = spyOn(await import("@/context/platform"), "usePlatform").mockReturnValue(platform)
        const started = Promise.withResolvers<ReturnType<typeof useServer>>()
        const dispose = render(
          () =>
            createComponent(ServerProvider, {
              defaultServer: url,
              canonicalLocalServer: url,
              get children() {
                started.resolve(useServer())
                return null
              },
            }),
          document.createElement("div"),
        )
        try {
          await run(await started.promise, platform)
        } finally {
          dispose()
        }
      }
      if (scenario === "re-added") {
        await launch((app) => {
          app.add({ type: "http", http: { url, password: "synthetic-only" } })
          expect(app.current?.http.password).toBe("synthetic-only")
        })
      }
      await launch(async (app, platform) => {
        expect(app.current?.http.password).toBeUndefined()
        app.add({ type: "http", http: { url } })
        app.projects.open(directory)
        using vcsReads = spyOn(storage(vcs.storage), "getItem")
        using terminalReads = spyOn(storage(terminal.storage), "getItem")
        await createRoot(async (dispose) => {
          try {
            const [vcsCache, , vcsReady] = persisted(vcs, createStore({ value: "" }), platform)
            const [terminalCache, , terminalReady] = persisted(terminal, createStore({ value: "" }), platform)
            await Promise.all([vcsReady, terminalReady])
            expect([vcsCache.value, terminalCache.value]).toEqual(["", ""])
            expect(vcsReads).not.toHaveBeenCalledWith(vcs.key)
            expect(terminalReads).not.toHaveBeenCalledWith(terminal.key)
          } finally {
            dispose()
          }
        })
      })
    },
  )

  test("isolates migrated password-only servers without username and never falls back to stale tab title on 401/403", async () => {
    const url = ServerConnection.Key.make("https://migrated-pw-only.example.test")
    const scope = ServerScope.fromServerKey(url)
    const migratedConn: ServerConnection.Http = {
      type: "http",
      requiresAuth: true,
      http: { url },
    }
    const tab: SessionTab = { type: "session", server: url, sessionId: "ses_legacy" }
    const key = tabKey(tab)

    const [persistedInfo, setPersistedInfo] = createStore<Record<string, TabInfo>>({
      [key]: { title: "Legacy Secret Title", directory: "/legacy" },
    })
    const [ready, setReady] = createSignal(false)
    const [servers] = createSignal<ServerConnection.Any[]>([migratedConn])

    const { dispose, store } = createRoot((d) => ({
      dispose: d,
      store: createTabInfoStore({
        servers,
        persistedInfo: [persistedInfo, setPersistedInfo, ready],
        keyForTab: tabKey,
      }),
    }))

    try {
      expect(store.info[key]).toBeUndefined()
      setReady(true)
      expect(persistedInfo[key]).toBeUndefined()
      expect(
        resolveTabFallbackTitle({
          missingSession: true,
          persistedTitle: "Legacy Secret Title",
          unknownTitle: "Unknown session",
        }),
      ).toBe("Unknown session")
      expect(
        resolveTabFallbackTitle({
          missingSession: false,
          persistedTitle: "Live Title",
          unknownTitle: "Unknown session",
        }),
      ).toBe("Live Title")
    } finally {
      dispose()
    }

    const map = new Map<string, string>()
    const vcsTarget = Persist.serverWorkspace(scope, "/repo", "vcs", ["vcs.v1"])
    map.set(vcsTarget.key, JSON.stringify({ value: { branch: "legacy-secret-branch" } }))
    const storage: SyncStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
      clear: () => map.clear(),
      key: (i) => Array.from(map.keys())[i] ?? null,
      get length() {
        return map.size
      },
    }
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
    const sdk = makeFakeServerSdk("a", scope, migratedConn)
    const rawSdk = sdk.serverSDK as unknown as {
      client: { vcs: { get: () => Promise<{ data: undefined }> } }
    }
    rawSdk.client.vcs.get = async () => ({ data: undefined })

    let child!: ReturnType<ReturnType<typeof createServerSyncContext>["child"]>[0]
    let disposeSync = () => {}
    createRoot((d) => {
      disposeSync = d
      const qc = createServerQueryClient()
      const sync = createServerSyncContext(sdk.serverSDK, qc, { platform, translate })
      child = sync.child("/repo", { bootstrap: true })[0]
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(child.vcs?.branch).toBeUndefined()
    } finally {
      disposeSync()
    }
  })

  test("isolates pending terminal titles and forgets them on credential change and server teardown", () => {
    const url = "https://handoff.example.test"
    const a: ServerConnection.Http = { type: "http", http: { url, password: "synthetic-a" } }
    const b: ServerConnection.Http = { type: "http", http: { url, password: "synthetic-b" } }
    const open: ServerConnection.Http = { type: "http", http: { url } }
    const workspace = url + "\0dir"
    const registry = createRoot((dispose) => ({
      dispose,
      servers: createServerContextRegistry({ owner: getOwner(), create: serverIdentityKey }),
    }))
    try {
      const first = registry.servers.ensure(a)
      setTerminalHandoff(workspace, ["Private title"], first)
      const pending = [a, b, open].map((conn) => getTerminalHandoff(workspace, serverIdentityKey(conn)))
      const second = registry.servers.ensure(b)
      const retired = getTerminalHandoff(workspace, first)
      setTerminalHandoff(workspace, ["B title"], second)
      registry.servers.prune([])
      expect({ pending, retired, removed: getTerminalHandoff(workspace, second) }).toEqual({
        pending: [["Private title"], undefined, undefined],
        retired: undefined,
        removed: undefined,
      })
    } finally {
      registry.dispose()
    }
  })

  test.each([
    { change: "stays on Home", rollsBack: true, showsToast: true },
    {
      change: "opens a session on the tab's server",
      path: `/server/${base64Encode("a")}/session/ses_2`,
      rollsBack: true,
    },
    { change: "opens another server", path: `/server/${base64Encode("b")}/session/ses_2`, rollsBack: true },
    { change: "replaces the server context", context: "replaced", rollsBack: false },
    { change: "removes the server context", context: "removed", rollsBack: false },
  ])("handles a failed rename from Home when the user $change", async ({ path, context, rollsBack, showsToast }) => {
    const [route, setRoute] = createSignal<LayoutRoute>(currentRoute("/", ""))
    const [session, setSession] = createSignal({ id: "ses_1", title: "Original A", directory: "/repo" } as Session)
    const toasts: Array<{ title: string; description?: string }> = []
    let rejectRename!: (error: Error) => void
    const ctx = {
      sdk: {
        api: {
          session: {
            rename: () =>
              new Promise<void>((_resolve, reject) => {
                rejectRename = reject
              }),
          },
        },
      },
      sync: { session: { remember: (value: Session) => void setSession(value) } },
    }
    const rememberReplacement = spyOn({ remember: (_session: Session) => {} }, "remember")
    const [serverCtx, setServerCtx] = createSignal<typeof ctx | undefined>(ctx)
    const mounted = createRoot((dispose) => ({
      dispose,
      rename: createSessionTabRename({
        route,
        session,
        serverCtx: serverCtx as unknown as Parameters<typeof createSessionTabRename>[0]["serverCtx"],
        requestFailedTitle: () => "Rename failed",
        onError: (toast) => toasts.push(toast),
      }),
    }))
    try {
      const pending = mounted.rename("Updated A")
      expect(session().title).toBe("Updated A")
      if (path) setRoute(currentRoute(path, ""))
      if (context === "replaced") setServerCtx({ ...ctx, sync: { session: { remember: rememberReplacement } } })
      if (context === "removed") setServerCtx(undefined)
      rejectRename(new Error("boom"))
      await pending
      expect(session().title).toBe(rollsBack ? "Original A" : "Updated A")
      expect(rememberReplacement).not.toHaveBeenCalled()
      expect(toasts).toEqual(showsToast ? [{ title: "Rename failed", description: "boom" }] : [])
    } finally {
      mounted.dispose()
    }
  })

  test("suppresses late rename rollback and error toasts after unmount, context switch, or cancellation", async () => {
    const toasts: Array<{ title: string; description?: string }> = []
    const rememberedA: string[] = []
    const rememberedB: string[] = []
    let rejectRenameA!: (error: unknown) => void
    const sessionA = { id: "ses_1", title: "Original A", directory: "/repo" } as Session
    const sessionB = { id: "ses_1", title: "Account B", directory: "/repo" } as Session

    const makeCtx = (label: "a" | "b", onReject: (fn: (error: unknown) => void) => void) => ({
      sdk: {
        api: {
          session: {
            rename: () =>
              new Promise<void>((_resolve, reject) => {
                onReject(reject)
              }),
          },
        },
      },
      sync: {
        session: {
          remember: (session: Session) => {
            if (label === "a") {
              rememberedA.push(session.title)
              return
            }
            rememberedB.push(session.title)
          },
        },
      },
    })

    const ctxA = makeCtx("a", (fn) => {
      rejectRenameA = fn
    })
    const ctxB = makeCtx("b", () => {})
    const routeA = currentRoute(`/server/${base64Encode("a")}/session/ses_2`, "")

    // Case (a): unmount while rename is in flight.
    const [activeCtx1, setActiveCtx1] = createSignal(ctxA)
    const mounted1 = createRoot((dispose) => ({
      dispose,
      rename: createSessionTabRename({
        session: () => sessionA,
        route: () => routeA,
        serverCtx: activeCtx1 as unknown as Parameters<typeof createSessionTabRename>[0]["serverCtx"],
        requestFailedTitle: () => "Rename failed (unmounted)",
        onError: (toast) => toasts.push(toast),
      }),
    }))
    const p1 = mounted1.rename("Updated A")
    mounted1.dispose()
    rejectRenameA(new Error("late failure after unmount"))
    await p1
    expect(rememberedA).toEqual(["Updated A"])
    expect(toasts).toEqual([])

    // Case (b): switch ctxA -> ctxB while rename is in flight.
    setActiveCtx1(ctxA)
    const mounted2 = createRoot((dispose) => ({
      dispose,
      rename: createSessionTabRename({
        session: () => (activeCtx1() === ctxA ? sessionA : sessionB),
        route: () => routeA,
        serverCtx: activeCtx1 as unknown as Parameters<typeof createSessionTabRename>[0]["serverCtx"],
        requestFailedTitle: () => "Rename failed (switched)",
        onError: (toast) => toasts.push(toast),
      }),
    }))
    const p2 = mounted2.rename("Updated A2")
    setActiveCtx1(ctxB)
    rejectRenameA(new Error("late failure after switch"))
    await p2
    expect(rememberedB).toEqual([])
    expect(toasts).toEqual([])
    mounted2.dispose()

    // Case (c): CancelledError while still active on ctxA produces no toast.
    const [activeCtx3] = createSignal(ctxA)
    const mounted3 = createRoot((dispose) => ({
      dispose,
      rename: createSessionTabRename({
        session: () => sessionA,
        route: () => routeA,
        serverCtx: activeCtx3 as unknown as Parameters<typeof createSessionTabRename>[0]["serverCtx"],
        requestFailedTitle: () => "Rename failed (cancelled)",
        onError: (toast) => toasts.push(toast),
      }),
    }))
    const p3 = mounted3.rename("Updated A3")
    rejectRenameA(new CancelledError())
    await p3
    expect(toasts).toEqual([])
    mounted3.dispose()

    // Case (d): genuine failure while still mounted and active rolls back A and reports error.
    const [activeCtx4] = createSignal(ctxA)
    const [route, setRoute] = createSignal(routeA)
    rememberedA.length = 0
    const mounted4 = createRoot((dispose) => ({
      dispose,
      rename: createSessionTabRename({
        session: () => sessionA,
        route,
        serverCtx: activeCtx4 as unknown as Parameters<typeof createSessionTabRename>[0]["serverCtx"],
        requestFailedTitle: () => "Rename failed (active)",
        onError: (toast) => toasts.push(toast),
      }),
    }))
    const p4 = mounted4.rename("Updated A4")
    rejectRenameA(new Error("boom"))
    await p4
    expect(rememberedA).toEqual(["Updated A4", "Original A"])
    expect(toasts).toEqual([{ title: "Rename failed (active)", description: "boom" }])

    // Navigating to Home or server B leaves A mounted with its original server context.
    for (const path of ["/", `/server/${base64Encode("b")}/session/ses_2`]) {
      rememberedA.length = 0
      toasts.length = 0
      setRoute(routeA)
      const pending = mounted4.rename("Background A")
      setRoute(currentRoute(path, ""))
      rejectRenameA(new Error("late failure on A"))
      await pending
      expect(rememberedA).toEqual(["Background A", "Original A"])
      expect(rememberedB).toEqual([])
      expect(toasts).toEqual([])
    }
    mounted4.dispose()
  })
})

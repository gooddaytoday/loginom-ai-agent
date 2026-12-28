import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import type { SyncStorage } from "@solid-primitives/storage"
import { base64Encode } from "@opencode-ai/core/util/encode"
import type { Platform } from "./platform"
import { Persist } from "@/utils/persist"
import {
  createServerProjects,
  isLocalHost,
  migrateCanonicalLocalServerState,
  nextServerAfterRemoval,
  purgeMigratedServerCaches,
  resolveServerList,
  ServerConnection,
  stripPersistedServerPasswords,
  stripServerPassword,
} from "./server"
import { ServerScope } from "@/utils/server-scope"

describe("resolveServerList", () => {
  test("lets startup auth_token credentials override a persisted same-url server", () => {
    const list = resolveServerList({
      stored: [{ url: "https://server.example.test" }],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "opencode",
            password: "secret",
          },
        },
      ],
    })

    expect(list).toHaveLength(1)
    expect(list[0]?.type).toBe("http")
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "opencode",
      password: "secret",
    })
    expect(list[0]?.type === "http" ? list[0].authToken : false).toBe(true)
    expect(ServerConnection.key(list[0]!) as string).toBe("https://server.example.test")
  })

  test("strips persisted passwords when startup has no auth_token", () => {
    const list = resolveServerList({
      stored: [
        {
          url: "https://server.example.test",
          username: "opencode",
          password: "synthetic-saved-password",
        },
        {
          type: "http",
          displayName: "Remote B",
          authToken: true,
          http: {
            url: "https://server-b.example.test",
            username: "admin",
            password: "synthetic-password-B",
          },
        },
      ],
      props: [{ type: "http", http: { url: "https://server.example.test" } }],
    })

    expect(list).toHaveLength(2)
    expect(list[0]?.type).toBe("http")
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "opencode",
    })
    expect("password" in list[0]!.http).toBe(false)
    expect(list[0]?.type === "http" ? list[0].authToken : true).toBeUndefined()
    expect(list[0]?.type === "http" ? list[0].requiresAuth : false).toBe(true)

    expect(list[1]).toEqual({
      type: "http",
      displayName: "Remote B",
      requiresAuth: true,
      http: {
        url: "https://server-b.example.test",
        username: "admin",
      },
    })
    expect("password" in list[1]!.http).toBe(false)
  })

  test("preserves startup props credentials even when stored entry has conflicting credentials", () => {
    const list = resolveServerList({
      stored: [
        {
          type: "http",
          displayName: "Primary",
          http: {
            url: "https://server.example.test",
            username: "stale-user",
            password: "synthetic-stale-password",
          },
        },
      ],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "startup-user",
            password: "synthetic-startup-password",
          },
        },
      ],
    })

    expect(list).toHaveLength(1)
    expect(list[0]).toEqual({
      type: "http",
      displayName: "Primary",
      authToken: true,
      requiresAuth: true,
      http: {
        url: "https://server.example.test",
        username: "startup-user",
        password: "synthetic-startup-password",
      },
    })
  })

  test("overrides startup username and password together when sessionCredentials are explicitly saved", () => {
    const list = resolveServerList({
      stored: [
        {
          url: "https://server.example.test",
          username: "stale-user",
          password: "synthetic-disk-password",
        },
      ],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "startup-user",
            password: "synthetic-startup-password",
          },
        },
      ],
      sessionCredentials: {
        "https://server.example.test": {
          username: "edited-user",
          password: "synthetic-edited-password",
        },
      },
    })

    expect(list).toHaveLength(1)
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "edited-user",
      password: "synthetic-edited-password",
    })
    expect(list[0]?.type === "http" ? list[0].authToken : true).toBeUndefined()
  })

  test("clears startup password and username when sessionCredentials explicitly clear them", () => {
    const passwordCleared = resolveServerList({
      stored: [{ url: "https://server.example.test", username: "edited-user" }],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "startup-user",
            password: "synthetic-startup-password",
          },
        },
      ],
      sessionCredentials: {
        "https://server.example.test": {
          username: "edited-user",
          password: undefined,
        },
      },
    })

    expect(passwordCleared).toHaveLength(1)
    expect(passwordCleared[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "edited-user",
    })
    expect("password" in passwordCleared[0]!.http).toBe(false)
    expect(passwordCleared[0]?.type === "http" ? passwordCleared[0].authToken : true).toBeUndefined()

    const bothCleared = resolveServerList({
      stored: [{ url: "https://server.example.test" }],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "startup-user",
            password: "synthetic-startup-password",
          },
        },
      ],
      sessionCredentials: {
        "https://server.example.test": {
          username: undefined,
          password: undefined,
        },
      },
    })

    expect(bothCleared).toHaveLength(1)
    expect(bothCleared[0]?.http).toEqual({ url: "https://server.example.test" })
    expect("username" in bothCleared[0]!.http).toBe(false)
    expect("password" in bothCleared[0]!.http).toBe(false)
    expect(bothCleared[0]?.type === "http" ? bothCleared[0].authToken : true).toBeUndefined()
  })
})

describe("stripServerPassword and stripPersistedServerPasswords", () => {
  test("removes password and authToken while retaining display metadata", () => {
    const stripped = stripServerPassword({
      type: "http",
      displayName: "Team Server",
      label: "remote",
      authToken: true,
      http: {
        url: "https://server.example.test",
        username: "admin",
        password: "synthetic-password-A",
      },
    })

    expect(stripped).toEqual({
      type: "http",
      displayName: "Team Server",
      label: "remote",
      requiresAuth: true,
      http: {
        url: "https://server.example.test",
        username: "admin",
      },
    })
    expect("password" in stripped.http).toBe(false)
    expect("authToken" in stripped).toBe(false)
  })

  test("preserves requiresAuth for password-only legacy servers without username and reports migrated URLs", () => {
    const migratedUrls: string[] = []
    const dirty = {
      list: [
        "https://open.test",
        { url: "https://pw-only-flat.test", password: "synthetic-password-only" },
        { url: "https://pw-only-empty-user.test", username: "", password: "synthetic-password-only-2" },
        {
          type: "http",
          displayName: "Wrapped PW Only",
          http: { url: "https://pw-only-wrapped.test", password: "synthetic-password-wrapped" },
        },
      ],
      projects: {},
      lastProject: {},
      recentlyClosed: {},
    }

    const migrated = stripPersistedServerPasswords(dirty, (urls) => migratedUrls.push(...urls))

    expect(migrated).toEqual({
      list: [
        "https://open.test",
        { url: "https://pw-only-flat.test", requiresAuth: true },
        { url: "https://pw-only-empty-user.test", username: "", requiresAuth: true },
        {
          type: "http",
          displayName: "Wrapped PW Only",
          requiresAuth: true,
          http: { url: "https://pw-only-wrapped.test" },
        },
      ],
      projects: {},
      lastProject: {},
      recentlyClosed: {},
    })
    expect(migratedUrls).toEqual([
      "https://pw-only-flat.test",
      "https://pw-only-empty-user.test",
      "https://pw-only-wrapped.test",
    ])

    const resolved = resolveServerList({
      stored: (migrated as { list: Parameters<typeof resolveServerList>[0]["stored"] }).list,
    })
    expect(resolved.find((item) => ServerConnection.key(item) === "https://open.test")).toEqual({
      type: "http",
      http: { url: "https://open.test" },
    })
    expect(resolved.find((item) => ServerConnection.key(item) === "https://pw-only-flat.test")).toEqual({
      type: "http",
      requiresAuth: true,
      http: { url: "https://pw-only-flat.test" },
    })
    expect(resolved.find((item) => ServerConnection.key(item) === "https://pw-only-wrapped.test")).toEqual({
      type: "http",
      displayName: "Wrapped PW Only",
      requiresAuth: true,
      http: { url: "https://pw-only-wrapped.test" },
    })

    const cleared = resolveServerList({
      stored: [{ url: "https://pw-only-flat.test", requiresAuth: true }],
      sessionCredentials: {
        "https://pw-only-flat.test": { username: undefined, password: undefined },
      },
    })
    expect(cleared[0]?.type === "http" ? cleared[0].requiresAuth : true).toBeUndefined()
  })

  test("purgeMigratedServerCaches deletes persisted vcs and terminal caches only for the migrated server", async () => {
    const stores = new Map<string, Map<string, string>>()
    const getMap = (name = "default") => {
      const existing = stores.get(name)
      if (existing) return existing
      const created = new Map<string, string>()
      stores.set(name, created)
      return created
    }
    const storageFor = (name?: string): SyncStorage => {
      const map = getMap(name)
      return {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => void map.set(key, value),
        removeItem: (key) => void map.delete(key),
        clear: () => map.clear(),
        key: (index: number) => Array.from(map.keys())[index] ?? null,
        get length() {
          return map.size
        },
      }
    }
    const platform: Platform = {
      platform: "desktop",
      openDirectoryPickerDialog: async () => null,
      openExternal: () => undefined,
      restart: async () => undefined,
      notify: async () => undefined,
      storage: storageFor,
    }

    const migratedScope = ServerScope.fromServerKey(ServerConnection.Key.make("https://pw-only-flat.test"))
    const otherScope = ServerScope.fromServerKey(ServerConnection.Key.make("https://other.test"))
    const migratedVcs = Persist.serverWorkspace(migratedScope, "/repo", "vcs", ["vcs.v1"])
    const migratedTerminal = Persist.serverWorkspace(migratedScope, base64Encode("/repo"), "terminal")
    const otherVcs = Persist.serverWorkspace(otherScope, "/repo", "vcs", ["vcs.v1"])
    const otherTerminal = Persist.serverWorkspace(otherScope, base64Encode("/repo"), "terminal")

    getMap(migratedVcs.storage).set(migratedVcs.key, JSON.stringify({ value: { branch: "secret-branch" } }))
    getMap(migratedTerminal.storage).set(
      migratedTerminal.key,
      JSON.stringify({ active: "pty_1", all: [{ id: "pty_1", buffer: "secret-buf" }] }),
    )
    getMap(otherVcs.storage).set(otherVcs.key, JSON.stringify({ value: { branch: "other-branch" } }))
    getMap(otherTerminal.storage).set(
      otherTerminal.key,
      JSON.stringify({ active: "pty_2", all: [{ id: "pty_2", buffer: "other-buf" }] }),
    )

    purgeMigratedServerCaches({ scope: migratedScope, directories: ["/repo"], platform })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(getMap(migratedVcs.storage).has(migratedVcs.key)).toBe(false)
    expect(getMap(migratedTerminal.storage).has(migratedTerminal.key)).toBe(false)
    expect(getMap(otherVcs.storage).has(otherVcs.key)).toBe(true)
    expect(getMap(otherTerminal.storage).has(otherTerminal.key)).toBe(true)
  })

  test("strips plaintext passwords from legacy persisted server lists and leaves clean state untouched", () => {
    const clean = {
      list: ["https://a.test", { url: "https://b.test", username: "admin" }],
      projects: {},
      lastProject: {},
      recentlyClosed: {},
    }
    expect(stripPersistedServerPasswords(clean)).toBe(clean)

    const dirty = {
      list: [
        "https://a.test",
        { url: "https://b.test", username: "admin", password: "synthetic-password-B" },
        {
          type: "http",
          displayName: "Server C",
          authToken: true,
          http: { url: "https://c.test", username: "ops", password: "synthetic-password-C" },
        },
      ],
      projects: { "https://b.test": [{ worktree: "/proj", expanded: true }] },
      lastProject: {},
      recentlyClosed: {},
    }

    expect(stripPersistedServerPasswords(dirty)).toEqual({
      list: [
        "https://a.test",
        { url: "https://b.test", username: "admin", requiresAuth: true },
        {
          type: "http",
          displayName: "Server C",
          requiresAuth: true,
          http: { url: "https://c.test", username: "ops" },
        },
      ],
      projects: { "https://b.test": [{ worktree: "/proj", expanded: true }] },
      lastProject: {},
      recentlyClosed: {},
    })
  })
})

test("treats WSL sidecars as remote server connections", () => {
  expect(
    ServerConnection.local({
      type: "sidecar",
      variant: "wsl",
      distro: "Debian",
      http: { url: "http://127.0.0.1:4097" },
    }),
  ).toBe(false)
  expect(ServerConnection.local({ type: "sidecar", variant: "base", http: { url: "http://127.0.0.1:4096" } })).toBe(
    true,
  )
  expect(ServerConnection.local({ type: "http", http: { url: "http://localhost:4096" } })).toBe(true)
  expect(ServerConnection.local({ type: "http", http: { url: "https://server.example.test" } })).toBe(false)
})

describe("isLocalHost", () => {
  test("rejects userinfo spoofing, lookalike hosts, non-http schemes, and invalid URLs", () => {
    expect(isLocalHost("http://localhost:x@remote.example:4096")).toBe(false)
    expect(isLocalHost("https://127.0.0.1:secret@remote.example")).toBe(false)
    expect(isLocalHost("http://user:pass@localhost:4096")).toBe(false)
    expect(isLocalHost("http://localhost.evil.test:4096")).toBe(false)
    expect(isLocalHost("ftp://localhost:4096")).toBe(false)
    expect(isLocalHost("ws://localhost:4096")).toBe(false)
    expect(isLocalHost("localhost:4096")).toBe(false)
    expect(isLocalHost("")).toBe(false)
    expect(isLocalHost("not-a-url")).toBe(false)
    expect(ServerConnection.local({ type: "http", http: { url: "http://localhost:x@remote.example:4096" } })).toBe(false)
  })

  test("accepts loopback HTTP/HTTPS URLs including IPv6 and paths", () => {
    expect(isLocalHost("http://[::1]:4096")).toBe(true)
    expect(isLocalHost("http://[::1]/path")).toBe(true)
    expect(isLocalHost("https://[::1]:4096")).toBe(true)
    expect(isLocalHost("http://localhost/path")).toBe(true)
    expect(isLocalHost("http://LOCALHOST:4096")).toBe(true)
    expect(isLocalHost("http://127.0.0.1/path")).toBe(true)
    expect(isLocalHost("https://127.0.0.1:4096")).toBe(true)
    expect(ServerConnection.local({ type: "http", http: { url: "http://[::1]:4096" } })).toBe(true)
    expect(ServerConnection.local({ type: "http", http: { url: "http://localhost/path" } })).toBe(true)
  })
})

test("active server removal falls back across built-in and persisted servers", () => {
  const local = { type: "sidecar", variant: "base", http: { url: "http://127.0.0.1:4096" } } as const
  const debian = {
    type: "sidecar",
    variant: "wsl",
    distro: "Debian",
    http: { url: "http://127.0.0.1:4097" },
  } as const

  expect(
    nextServerAfterRemoval(
      [local, debian],
      ServerConnection.Key.make("wsl:Debian"),
      ServerConnection.Key.make("sidecar"),
    ),
  ).toBe(ServerConnection.Key.make("sidecar"))
})

describe("createServerProjects", () => {
  test("keeps active and explicit server buckets in one reactive store", () => {
    createRoot((dispose) => {
      const [scope] = createSignal(ServerScope.local)
      const [store, setStore] = createStore({ projects: {}, lastProject: {}, recentlyClosed: {} })
      const active = createServerProjects({ scope, store, setStore })
      const remote = createServerProjects({ scope: () => "https://debian.example" as ServerScope, store, setStore })

      remote.open("/repo")
      expect(remote.list()).toEqual([{ worktree: "/repo", expanded: true }])
      expect(active.list()).toEqual([])

      const adopted = createServerProjects({ scope: () => "https://debian.example" as ServerScope, store, setStore })
      expect(adopted.list()).toEqual([{ worktree: "/repo", expanded: true }])

      adopted.close("/repo")
      expect(remote.list()).toEqual([])
      dispose()
    })
  })

  test("tracks recently closed projects and drops them when reopened", () => {
    createRoot((dispose) => {
      const [scope] = createSignal(ServerScope.local)
      const [store, setStore] = createStore({ projects: {}, lastProject: {}, recentlyClosed: {} })
      const projects = createServerProjects({ scope, store, setStore })

      projects.open("/a")
      projects.open("/b")
      projects.close("/a")
      expect(projects.recentlyClosed()).toEqual(["/a"])

      projects.close("/b")
      expect(projects.recentlyClosed()).toEqual(["/b", "/a"])

      projects.open("/a")
      expect(projects.recentlyClosed()).toEqual(["/b"])
      expect(projects.list()).toEqual([{ worktree: "/a", expanded: true }])
      dispose()
    })
  })

  test("remove drops a project without recording it as recently closed", () => {
    createRoot((dispose) => {
      const [scope] = createSignal(ServerScope.local)
      const [store, setStore] = createStore({ projects: {}, lastProject: {}, recentlyClosed: {} })
      const projects = createServerProjects({ scope, store, setStore })

      projects.open("/repo/subdir")
      projects.remove("/repo/subdir")
      expect(projects.list()).toEqual([])
      expect(projects.recentlyClosed()).toEqual([])
      dispose()
    })
  })

  test("retains recently closed history beyond the visible display limit", () => {
    createRoot((dispose) => {
      const [scope] = createSignal(ServerScope.local)
      const [store, setStore] = createStore({ projects: {}, lastProject: {}, recentlyClosed: {} })
      const projects = createServerProjects({ scope, store, setStore })

      // Closing 6 projects keeps all 6 in the store even though only 5 are displayed;
      // this prevents display-filtered entries from evicting still-visible ones.
      for (const dir of ["/1", "/2", "/3", "/4", "/5", "/6"]) {
        projects.open(dir)
        projects.close(dir)
      }
      expect(projects.recentlyClosed()).toEqual(["/6", "/5", "/4", "/3", "/2", "/1"])
      dispose()
    })
  })

  test("caps recently closed history at the store limit", () => {
    createRoot((dispose) => {
      const [scope] = createSignal(ServerScope.local)
      const [store, setStore] = createStore({ projects: {}, lastProject: {}, recentlyClosed: {} })
      const projects = createServerProjects({ scope, store, setStore })

      for (let i = 1; i <= 20; i++) {
        projects.open(`/p${i}`)
        projects.close(`/p${i}`)
      }
      expect(projects.recentlyClosed()).toHaveLength(16)
      expect(projects.recentlyClosed()[0]).toBe("/p20")
      expect(projects.recentlyClosed().at(-1)).toBe("/p5")
      dispose()
    })
  })

  test("dedupes recently closed entries by normalized path", () => {
    createRoot((dispose) => {
      const [scope] = createSignal(ServerScope.local)
      const [store, setStore] = createStore({ projects: {}, lastProject: {}, recentlyClosed: {} })
      const projects = createServerProjects({ scope, store, setStore })

      projects.close("/repo")
      projects.close("/repo/")
      expect(projects.recentlyClosed()).toEqual(["/repo/"])
      dispose()
    })
  })
})

describe("migrateCanonicalLocalServerState", () => {
  test("moves an existing canonical web bucket into local scope", () => {
    expect(
      migrateCanonicalLocalServerState(
        {
          list: [],
          projects: { "https://opencode.example.com": [{ worktree: "/remote", expanded: true }] },
          lastProject: { "https://opencode.example.com": "/remote" },
        },
        ServerConnection.Key.make("https://opencode.example.com"),
      ),
    ).toEqual({
      list: [],
      projects: { local: [{ worktree: "/remote", expanded: true }] },
      lastProject: { local: "/remote" },
    })
  })

  test("preserves existing local state while merging a canonical web bucket", () => {
    expect(
      migrateCanonicalLocalServerState(
        {
          projects: {
            local: [{ worktree: "/local", expanded: false }],
            "https://opencode.example.com": [
              { worktree: "/local", expanded: true },
              { worktree: "/remote", expanded: true },
            ],
          },
          lastProject: { local: "/local", "https://opencode.example.com": "/remote" },
        },
        ServerConnection.Key.make("https://opencode.example.com"),
      ),
    ).toEqual({
      projects: {
        local: [
          { worktree: "/local", expanded: false },
          { worktree: "/remote", expanded: true },
        ],
      },
      lastProject: { local: "/local" },
    })
  })
})

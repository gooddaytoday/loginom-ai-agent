import { describe, expect, test } from "bun:test"
import type { SyncStorage } from "@solid-primitives/storage"
import { Show, createComponent, createMemo, createRoot, createSignal, onCleanup } from "solid-js"
import { render } from "solid-js/web"
import type { Platform } from "@/context/platform"
import type { DirectorySDK } from "@/context/sdk"
import { ServerConnection } from "@/context/server"
import { clearTerminalAuthState, createWorkspaceTerminalSession } from "@/context/terminal"
import { terminalIdFromMountKey, terminalMountKey } from "@/pages/session/terminal-mount-key"
import { Persist } from "@/utils/persist"
import { serverCredentialFingerprint } from "@/utils/server-health"
import { ServerScope } from "@/utils/server-scope"

type FakeSocket = {
  sdkId: string
  password: string
  ptyId: string
  closedCode: number | undefined
}

function makeFakeSdk(id: string, password: string) {
  const updates: Array<{ ptyID: string; rows?: number; cols?: number }> = []
  const listeners = new Set<(event: { properties: { id: string } }) => void>()
  const sdk = {
    id,
    password,
    directory: "/repo",
    url: "https://server.example.test",
    protocol: Promise.resolve("v1" as const),
    event: {
      on(_name: string, fn: (event: { properties: { id: string } }) => void) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    client: {
      pty: {
        async update(input: { ptyID: string; title?: string; size?: { rows: number; cols: number } }) {
          updates.push({ ptyID: input.ptyID, rows: input.size?.rows, cols: input.size?.cols })
          return { data: undefined }
        },
        async create(input: { title?: string }) {
          return { data: { id: "pty_new", title: input.title ?? "Terminal 1" } }
        },
        async remove() {
          return { data: undefined }
        },
      },
    },
    api: {
      pty: {
        async update(input: { ptyID: string; title?: string; size?: { rows: number; cols: number } }) {
          updates.push({ ptyID: input.ptyID, rows: input.size?.rows, cols: input.size?.cols })
          return { data: undefined }
        },
        async create(input: { title?: string }) {
          return { data: { id: "pty_new", title: input.title ?? "Terminal 1" } }
        },
        async remove() {
          return { data: undefined }
        },
      },
    },
  }
  return { sdk: sdk as unknown as DirectorySDK, meta: { id, password }, updates }
}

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
  return { map, storage }
}

describe("terminal SDK rebind", () => {
  test("unmounts old terminal, closes its socket, skips stale update, and rebinds when sdk changes for the same active pty", async () => {
    const scope = ServerScope.fromServerKey(ServerConnection.Key.make("https://server.example.test"))
    const dir = "/repo"
    const memory = makeMemoryStorage()
    const target = Persist.serverWorkspace(scope, dir, "terminal")
    memory.map.set(
      target.key,
      JSON.stringify({
        active: "pty_123",
        all: [{ id: "pty_123", title: "Terminal 1", titleNumber: 1 }],
      }),
    )

    const platform: Platform = {
      platform: "desktop",
      openDirectoryPickerDialog: async () => null,
      openExternal: () => undefined,
      restart: async () => undefined,
      notify: async () => undefined,
      storage: () => memory.storage,
    }

    const first = makeFakeSdk("sdk-1", "synthetic-old")
    const second = makeFakeSdk("sdk-2", "synthetic-new")
    const sdkMeta = new WeakMap<object, { id: string; password: string }>()
    sdkMeta.set(first.sdk, first.meta)
    sdkMeta.set(second.sdk, second.meta)

    const sockets: FakeSocket[] = []
    let mountCount = 0
    let currentOps: ReturnType<ReturnType<typeof createWorkspaceTerminalSession>["bind"]> | undefined

    const host = document.createElement("div")
    document.body.append(host)

    let dispose = () => {}
    try {
      const [opened, setOpened] = createSignal(true)
      const [unrelated, setUnrelated] = createSignal(0)
      const [sdk, setSdk] = createSignal<DirectorySDK>(first.sdk)

      dispose = render(() => {
        let previous:
          | { sdk: DirectorySDK; dispose: VoidFunction; value: ReturnType<typeof createWorkspaceTerminalSession> }
          | undefined
        const session = createMemo(() => {
          const currentSdk = sdk()
          if (previous && previous.sdk === currentSdk) return previous.value
          previous?.dispose()
          const created = createRoot((disposeSession) => ({
            sdk: currentSdk,
            dispose: disposeSession,
            value: createWorkspaceTerminalSession(currentSdk, dir, scope, undefined, platform),
          }))
          previous = created
          return created.value
        })
        onCleanup(() => previous?.dispose())

        const activeTerminalKey = createMemo(() =>
          terminalMountKey({
            opened: opened(),
            activeId: session().active(),
            sdk: sdk(),
          }),
        )

        return createComponent(Show, {
          get when() {
            return activeTerminalKey()
          },
          keyed: true,
          children(key: string) {
            const id = terminalIdFromMountKey(key)
            const ops = session().bind()
            const captured = sdkMeta.get(sdk())!
            currentOps = ops
            mountCount += 1
            const socket: FakeSocket = {
              sdkId: captured.id,
              password: captured.password,
              ptyId: id,
              closedCode: undefined,
            }
            sockets.push(socket)
            onCleanup(() => {
              socket.closedCode = 1000
              ops.update({ id, rows: 24, cols: 80 })
            })
            const el = document.createElement("div")
            el.dataset.sdkId = captured.id
            el.dataset.ptyId = id
            el.textContent = `${captured.id}:${id}`
            return el
          },
        })
      }, host)

      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mountCount).toBe(1)
      expect(sockets).toEqual([{ sdkId: "sdk-1", password: "synthetic-old", ptyId: "pty_123", closedCode: undefined }])

      setSdk(second.sdk)
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mountCount).toBe(2)
      expect(sockets).toEqual([
        { sdkId: "sdk-1", password: "synthetic-old", ptyId: "pty_123", closedCode: 1000 },
        { sdkId: "sdk-2", password: "synthetic-new", ptyId: "pty_123", closedCode: undefined },
      ])
      expect(first.updates).toEqual([])
      expect(host.textContent).toBe("sdk-2:pty_123")

      currentOps?.update({ id: "pty_123", rows: 40, cols: 120 })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(first.updates).toEqual([])
      expect(second.updates).toEqual([{ ptyID: "pty_123", rows: 40, cols: 120 }])

      setUnrelated(unrelated() + 1)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(mountCount).toBe(2)
      expect(sockets[1].closedCode).toBeUndefined()

      setOpened(false)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(sockets[1].closedCode).toBe(1000)
    } finally {
      dispose()
      host.remove()
    }
  })

  test("isolates authenticated terminal state in memory per credential fingerprint without persisting scrollback", async () => {
    const scope = ServerScope.fromServerKey(ServerConnection.Key.make("https://auth-terminal.example.test"))
    const dir = "/repo"
    const memory = makeMemoryStorage()
    const target = Persist.serverWorkspace(scope, dir, "terminal")
    memory.map.set(
      target.key,
      JSON.stringify({
        active: "pty_unauth",
        all: [{ id: "pty_unauth", title: "Unauth", titleNumber: 1, buffer: "unauth-scrollback" }],
      }),
    )

    const platform: Platform = {
      platform: "desktop",
      openDirectoryPickerDialog: async () => null,
      openExternal: () => undefined,
      restart: async () => undefined,
      notify: async () => undefined,
      storage: () => memory.storage,
    }

    const authA = serverCredentialFingerprint({ username: "user-a", password: "synthetic-password-A" })
    const authB = serverCredentialFingerprint({ username: "user-b", password: "synthetic-password-B" })
    const sdkA = makeFakeSdk("sdk-auth-a", "synthetic-password-A")
    const sdkB = makeFakeSdk("sdk-auth-b", "synthetic-password-B")
    const sdkUnauth = makeFakeSdk("sdk-unauth", "")

    const seed = createRoot((dispose) => {
      const sessionA = createWorkspaceTerminalSession(sdkA.sdk, dir, scope, undefined, platform, authA)
      expect(sessionA.all()).toEqual([])
      sessionA.open("pty_a")
      // Seed PTY directly via clone/new-compatible update after adding via api mock
      sessionA.new()
      return { dispose, sessionA }
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    seed.sessionA.update({ id: "pty_new", buffer: "secret-scrollback-A", scrollY: 42 })
    expect(seed.sessionA.all()[0]?.buffer).toBe("secret-scrollback-A")
    seed.dispose()

    // Nothing from account A should ever be written to persisted storage.
    const serialized = Array.from(memory.map.values()).join("\n")
    expect(serialized).not.toContain("secret-scrollback-A")
    expect(serialized).not.toContain("pty_new")
    expect(serialized).toContain("unauth-scrollback")

    // Re-entering account A before auth-state cleanup retains its in-memory session state.
    createRoot((dispose) => {
      const sessionA2 = createWorkspaceTerminalSession(sdkA.sdk, dir, scope, undefined, platform, authA)
      expect(sessionA2.all()[0]?.buffer).toBe("secret-scrollback-A")
      dispose()
    })

    // Account B sees a clean empty state, never A or unauth scrollback.
    createRoot((dispose) => {
      const sessionB = createWorkspaceTerminalSession(sdkB.sdk, dir, scope, undefined, platform, authB)
      expect(sessionB.all()).toEqual([])
      dispose()
    })

    // Unauthenticated session still sees only its own storage entry, never A.
    const unauth = createRoot((dispose) => ({
      dispose,
      session: createWorkspaceTerminalSession(sdkUnauth.sdk, dir, scope, undefined, platform, ""),
    }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unauth.session.all().map((item) => item.buffer)).toEqual(["unauth-scrollback"])
    unauth.dispose()

    // Clearing auth state for A wipes A's in-memory scrollback.
    clearTerminalAuthState(scope, authA)
    createRoot((dispose) => {
      const sessionA3 = createWorkspaceTerminalSession(sdkA.sdk, dir, scope, undefined, platform, authA)
      expect(sessionA3.all()).toEqual([])
      dispose()
    })
  })
})

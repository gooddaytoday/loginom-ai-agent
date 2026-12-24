import { MemoryRouter, createMemoryHistory } from "@solidjs/router"
import { createMemo, Show } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { render } from "solid-js/web"
import type { Bridge, BridgeMessage } from "@opencode/plugin/gui/host"
import { UpdaterState } from "@opencode/plugin/gui/updater"
import { Schema } from "effect"
import type { SshItem, SshState } from "../../../gui-plugins/src/ssh/contract"
import type { WslServerRuntime, WslServersState } from "../../../gui-plugins/src/wsl/contract"
import { AppBaseProviders, AppInterface } from "../../src/app"
import { PlatformProvider, type Platform } from "../../src/runtime/platform/platform"
import { ServerConnection } from "../../src/runtime/server/registry"
import { usePluginServers } from "../../src/runtime/plugin/servers"

/** The input of a WSL or SSH method this fixture answers. */
type FixtureInput = { id?: string; name?: string; target?: string; prompt?: string; value?: string }

/** A main-side method: SSH `start` answers with the state revision, the others with nothing. */
type FixtureMethod = (input: FixtureInput) => number | void

// A desktop window. `wsl` is the Ubuntu server's endpoint (default `server`); updating Loginom AI Agent CLI restarts it on `restart`
// (default `wsl`). `ssh` adds a saved SSH server `box`, ready on that endpoint with password `ssh-1`; each connect
// brings up a new remote server with the next password (`ssh-2`, ...). `storage=async` stores in localStorage behind
// asynchronous reads like the desktop app's; reads of keys matching the pattern `hold` wait for "Load held storage".
/** What the desktop side answers about projects' folders. A test sets it before the window opens. */
export type LoginomFolders = {
  /** Every call about a project's content, as `method input`. */
  calls: string[]
  instructions: Record<string, string>
  /** Files in a project's root. */
  other: string[]
  added: unknown[]
  replaced: unknown
}

export function mount(input: {
  server: string
  mode: "failed" | "stopped" | "ready"
  locale: "en" | "ru"
  wsl?: string | null
  cli?: string | null
  restart?: string | null
  path?: string | null
  ssh?: string | null
  storage?: string | null
  hold?: string | null
  /** Comma-separated installed distributions for the add-server dialog. */
  distros?: string | null
  onlineBlocked?: boolean
  legacyWsl?: boolean
  runtimeMissing?: boolean
  /** Holds the distribution refresh job while inspecting disabled dialog controls. */
  busy?: string | null
  /** Enables the updater Ipc; check and install reject with this message, which may be empty. */
  updater?: string | null
  updaterState?: string | null
  updaterCheckResult?: string | null
  updaterDownloadError?: string | null
  groupedSettings?: boolean
  loginomWindow?: string | null
  /** Whether this window answers «Открыть чат»; the main process picks one of the application's windows. */
  loginomFront?: string | null
  updaterVersion?: string | null
}) {
  const root = document.getElementById("root")

  if (!root) throw new Error("Missing fixture root")
  const history = createMemoryHistory()
  history.set({ value: input.path ?? "/settings", replace: true, scroll: false })
  const endpoint = { url: input.wsl ?? input.server }
  const ready = () => ({ kind: "ready" as const, url: endpoint.url, password: null })
  const held = Promise.withResolvers<void>()
  const distros = input.distros?.split(",").filter(Boolean) ?? []
  const cliVersion = input.cli === "current" ? "current" : "old"

  const updaterState = input.updaterState
    ? Schema.decodeUnknownSync(Schema.fromJsonString(UpdaterState))(input.updaterState)
    : undefined

  const updaterCheckResult = input.updaterCheckResult
    ? Schema.decodeUnknownSync(Schema.fromJsonString(UpdaterState))(input.updaterCheckResult)
    : updaterState

  const storage = (name?: string) => {
    const item = (key: string) => (name ? `${name}:${key}` : key)

    return {
      getItem: async (key: string) => {
        if (input.hold && new RegExp(input.hold).test(key)) await held.promise

        return localStorage.getItem(item(key))
      },
      setItem: async (key: string, value: string) => localStorage.setItem(item(key), value),
      removeItem: async (key: string) => localStorage.removeItem(item(key)),
    }
  }

  render(() => {
    const [store, setStore] = createStore<{
      calls: string[]
      connects: number
      passphraseAnswered: boolean
      available: boolean
      state: WslServersState
      ssh: SshState
      proxy: { enabled: boolean; status: "none" }
    }>({
      calls: [],
      connects: 0,
      passphraseAnswered: false,
      available: true,
      proxy: { enabled: true, status: "none" },
      ssh: {
        revision: 0,
        servers: input.ssh
          ? [
              {
                config: { id: "box", target: "box", name: "box" },
                saved: true,
                stage: "ready",
                http: { url: input.ssh, password: "ssh-1" },
                detail: "",
              },
            ]
          : [],
      },
      state: {
        runtime: input.runtimeMissing
          ? { available: false, version: null, error: "WSL is not installed", downloadsBlocked: input.onlineBlocked ?? false }
          : { available: true, version: input.legacyWsl ? "2.3.26.0" : "2", error: null },
        installed: distros.map((name) => ({ name, version: name === "Debian-WSL1" ? 1 : 2, isDefault: false })),
        onlineBlocked: input.onlineBlocked ?? false,
        online: input.legacyWsl && !input.onlineBlocked
          ? [{ name: "Ubuntu-24.04", label: "Ubuntu 24.04", install: "wsl-update" }, { name: "Ubuntu", label: "Ubuntu", install: "appx" }]
          : distros.length && !input.onlineBlocked
          ? ["Debian", "FedoraLinux-43", "openSUSE-Tumbleweed", "OracleLinux_9_1", "kali-linux"].map((name) => ({
              name,
              label: name,
            }))
          : [],
        distroProbes: Object.fromEntries(
          distros.map((name) => [name, { name, canExecute: true, hasBash: true, hasArchiveTools: true, error: null }]),
        ),
        pendingRestart: false,
        hostJob: input.busy ? "busy" : "idle",
        distroJobs: {},
        servers: [
          {
            config: { id: "wsl:Ubuntu", distro: "Ubuntu" },
            runtime: (
              {
                ready: ready(),
                failed: { kind: "failed", message: "WSL failed to start" },
                stopped: { kind: "stopped" },
              } satisfies Record<typeof input.mode, WslServerRuntime>
            )[input.mode],
          },
        ],
        opencodeChecks: {
          ...Object.fromEntries(
            distros.map((name) => [
              name,
              {
                distro: name,
                resolvedPath: null,
                version: null,
                expectedVersion: "current",
                matchesDesktop: null,
                error: null,
              },
            ]),
          ),
          Ubuntu: {
            distro: "Ubuntu",
            resolvedPath: input.cli === "missing" ? null : "/usr/bin/loginom-ai-agent-cli",
            version: input.cli === "missing" ? null : cliVersion,
            expectedVersion: "current",
            matchesDesktop: input.cli === "missing" ? null : input.cli === "current",
            error: null,
          },
        },
      },
    })

    // The main-process WSL and SSH plugins, as the plugin bridge sees them.
    const listeners = new Set<(message: BridgeMessage) => void>()
    const native: Record<string, () => unknown> = {
      ssh: () => store.ssh,
      wsl: () => store.state,
      "loginom-gui.system-proxy": () => store.proxy,
    }
    const snapshot = (ipc: string) => structuredClone(unwrap(native[ipc]()))

    const publish = (ipc: string) =>
      listeners.forEach((listener) => listener({ type: "state", ipc, state: snapshot(ipc) }))

    // The contract state is deeply readonly, so each action replaces the changed branch.
    const setRuntime = (id: string | undefined, runtime: WslServerRuntime) =>
      setStore("state", (state) => ({
        servers: state.servers.map((server) => (server.config.id === id ? { ...server, runtime } : server)),
      }))

    const setSsh = (item: Partial<SshItem>) =>
      setStore("ssh", (state) => ({
        revision: state.revision + 1,
        servers: state.servers.map((server) => ({ ...server, ...item })),
      }))

    const wsl = {
      // Like main: stops the distro's server, updates the product CLI, then starts the server again on a new endpoint.
      installOpencode(value) {
        const name = value.name ?? ""
        const id = store.state.servers.find((server) => server.config.distro === name)?.config.id
        setStore("calls", (calls) => [...calls, `update:${value.name}`])
        setRuntime(id, { kind: "stopped" })
        publish("wsl")
        setStore("state", (state) => ({
          opencodeChecks: {
            ...state.opencodeChecks,
            [name]: {
              distro: name,
              resolvedPath: "/usr/bin/loginom-ai-agent-cli",
              version: "current",
              expectedVersion: "current",
              matchesDesktop: true,
              error: null,
            },
          },
        }))
        endpoint.url = input.restart ?? endpoint.url
        setRuntime(id, ready())
      },
      startServer(value) {
        setStore("calls", (calls) => [...calls, `start:${value.id}`])
        setRuntime(value.id, ready())
      },
      stopServer(value) {
        setStore("calls", (calls) => [...calls, `stop:${value.id}`])
        setRuntime(value.id, { kind: "stopped" })
      },
      removeServer(value) {
        setStore("calls", (calls) => [...calls, `remove:${value.id}`])
        setStore("state", (state) => ({ servers: state.servers.filter((server) => server.config.id !== value.id) }))
      },
    } satisfies Readonly<Record<string, FixtureMethod>>

    const ssh = {
      // Like main: a connect opens a new tunnel to a remote server with a new password.
      start(value) {
        setStore("connects", (count) => count + 1)

        if (!store.ssh.servers.length && value.id && value.target) {
          const config = { id: value.id, target: value.target, name: value.name ?? "" }

          setStore("ssh", (state) => ({
            revision: state.revision + 1,
            servers: [{ config, saved: false, stage: "connecting", detail: "" }],
          }))

          if (value.target === "ssh dev@key-fallback")
            setSsh({
              stage: "authentication",
              prompt: { id: "key", text: "Enter passphrase for key 'id_ed25519':", confirm: false },
            })

          return store.ssh.revision
        }

        setSsh({ stage: "ready", http: { url: input.ssh ?? "", password: `ssh-${store.connects + 1}` } })

        return store.ssh.revision
      },
      respond(value) {
        const server = store.ssh.servers.find((item) => item.config.id === value.id)

        if (!server?.prompt || server.prompt.id !== value.prompt) throw new Error("Unexpected SSH prompt")

        if (value.prompt === "key" && value.value === "incorrect-passphrase")
          return setStore("passphraseAnswered", true)

        if (value.prompt !== "account" || value.value !== "fixture-password") throw new Error("Unexpected SSH answer")
        setSsh({ saved: true, stage: "ready", prompt: undefined, http: { url: input.server, password: "ssh-1" } })
      },
    } satisfies Readonly<Record<string, FixtureMethod>>

    const methods = new Map<string, Readonly<Record<string, FixtureMethod>>>([
      ["wsl", wsl],
      ["ssh", ssh],
    ])

    const loginomNavigation = !!localStorage.getItem("opencode.e2e.loginom-navigation")
    let sidebarChange: string | null = null

    const folders: LoginomFolders = {
      calls: [],
      instructions: {},
      other: [],
      added: [],
      replaced: null,
      ...(window as Window & { loginomFolders?: Partial<LoginomFolders> }).loginomFolders,
    }
    Object.assign(window, { loginomFolders: folders })

    const projectContent = (method: string, value: unknown) => {
      // SAFETY: the folders contract gives these methods a directory, alone or beside a text or a name.
      const target = value as { directory: string; text: string }
      const answers: Record<string, () => unknown> = {
        project: () => `C:/Loginom/Loginom AI Agent/Проекты/${value}`,
        projectSources: () => folders.other,
        readProjectInstructions: () => folders.instructions[String(value)] ?? "",
        saveProjectInstructions: () => void (folders.instructions[target.directory] = target.text),
        addProjectDocuments: () => folders.added,
        replaceProjectDocument: () => folders.replaced,
        openProjectDocument: () => undefined,
        removeProjectDocument: () => undefined,
      }

      if (!answers[method]) return
      folders.calls.push(`${method} ${JSON.stringify(value)}`)

      return { output: answers[method]() }
    }

    const bridge: Bridge = {
      packaged: false,
      async call(request) {
        if (request.ipc === "loginom-gui.folders" && loginomNavigation) {
          if (request.method === "validateProject" || request.method === "removeProject") return

          if (request.method === "projectMovePending") return null

          if (request.method === "draftDirectory") return `C:/Loginom/drafts/${request.input}`

          if (request.method === "isDraftDirectory") return String(request.input).startsWith("C:/Loginom/drafts/")

          if (request.method === "conversation") return `C:/Loginom/Loginom AI Agent/Без проекта/${request.input}`

          const content = projectContent(request.method, request.input)

          if (content) return content.output

          if (request.method === "claimSidebarChange") {
            if (sidebarChange) return null

            sidebarChange = "sidebar-change"

            return sidebarChange
          }

          if (request.method === "releaseSidebarChange" && request.input === sidebarChange) {
            sidebarChange = null

            return
          }
        }

        if (request.ipc === "loginom-gui.system-proxy" && loginomNavigation) {
          if (request.method !== "set") return { ...store.proxy }
          setStore("calls", (calls) => [...calls, `system-proxy:${request.input}`])
          setStore("proxy", "enabled", request.input === true)

          return publish(request.ipc)
        }

        if (request.ipc === "loginom-gui.window" && input.loginomWindow) {
          if (request.method === "track") return

          if (request.method === "front") {
            setStore("calls", (calls) => [...calls, `front:${request.input}`])

            return input.loginomFront === "yes"
          }

          if (request.method === "show") {
            setStore("calls", (calls) => [...calls, JSON.stringify(request.input)])

            return { focus: input.loginomWindow }
          }
        }

        if (request.ipc === "updater" && input.updater != null) throw new Error(input.updater)

        if (request.ipc === "updater" && updaterState) {
          if (request.method === "download") {
            const { version } = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }))(request.input)

            setStore("calls", (calls) => [...calls, `updater:download:${version}`])

            if (input.updaterDownloadError != null) throw Error(input.updaterDownloadError)

            return
          }

          setStore("calls", (calls) => [...calls, `updater:${request.method}`])

          return request.method === "check" ? updaterCheckResult : null
        }

        const method = methods.get(request.ipc)?.[request.method]

        if (!method) throw new Error("Unexpected fixture action")
        // SAFETY: every WSL and SSH method the fixture answers takes a struct of these optional string fields.
        const result = method(request.input as FixtureInput)
        publish(request.ipc)

        return result ?? null
      },
      async subscribe(ipc) {
        if (ipc === "loginom-gui.folders" && loginomNavigation) return { available: true }

        if (ipc === "loginom-gui.system-proxy" && loginomNavigation) return { available: true, state: snapshot(ipc) }

        if (ipc === "loginom-gui.window" && input.loginomWindow) return { available: true }

        if (ipc === "updater" && input.updater != null) return { available: true, state: { status: "idle" } }

        if (ipc === "updater" && updaterState) return { available: true, state: updaterState }

        if (ipc === "wsl" || ipc === "ssh") return { available: true, state: snapshot(ipc) }

        return { available: false }
      },
      on(listener) {
        listeners.add(listener)

        return () => listeners.delete(listener)
      },
      embed: () => undefined,
      capture: async () => undefined,
      runMenubarItem: () => undefined,
      configure: () => undefined,
      pluginGuis: async () => ({ plugins: [], reserved: [] }),
      manager: {
        list: async () => [],
        enable: async () => undefined,
        disable: async () => undefined,
        reload: async () => undefined,
      },
    }

    const unused = async () => {
      throw new Error("Unexpected fixture action")
    }

    const platform: Platform = {
      platform: "desktop",
      version: updaterState && "0.5.0",
      os: "windows",
      windowID: "settings-wsl-test",
      openExternal: (url) => {
        window.open(url, "_blank", "noopener,noreferrer")
      },
      openDirectoryPickerDialog: async () => null,
      getPathForFile: (file) => `/data/${file.name}`,
      // As a system notification does; `recordNotifications` reads them.
      notify: async (title, description) => void new Notification(title, { body: description }),
      exportDebugLogs: async () => {
        setStore("calls", (calls) => [...calls, "logs.export"])

        return "logs.zip"
      },
      restart: unused,
      plugins: bridge,
    }

    if (input.storage === "async") platform.storage = storage

    if (updaterState && input.updaterVersion) platform.version = input.updaterVersion

    function Interface() {
      const pluginServers = usePluginServers()

      const servers = createMemo<ServerConnection.Any[]>(() => [
        { type: "sidecar", variant: "base", displayName: "Local Server", http: { url: input.server } },
        ...pluginServers.list(),
      ])

      return (
        <Show when={pluginServers.ready()}>
          <AppInterface servers={servers()} router={(props) => <MemoryRouter {...props} history={history} />} />
        </Show>
      )
    }

    return (
      <PlatformProvider value={platform}>
        <AppBaseProviders locale={input.groupedSettings || input.loginomWindow ? "ru" : input.locale}>
          <div hidden={input.groupedSettings || !!input.loginomWindow || !!updaterState}>
            <output aria-label={updaterState ? "Updater actions" : input.loginomWindow ? "Loginom actions" : "WSL actions"}>
              {store.calls.join(",")}
            </output>
            {/* The WSL plugin's main side going away, as on a reload or failure, and coming back. */}
            <label>
              <input
                type="checkbox"
                checked={store.available}
                onChange={(event) => {
                  const available = event.currentTarget.checked
                  setStore("available", available)
                  listeners.forEach((listener) => listener({ type: "available", ipc: "wsl", available }))

                  if (available) publish("wsl")
                }}
              />
              WSL plugin
            </label>
            {/* The SSH plugin's main side going away and coming back. */}
            <label>
              <input
                type="checkbox"
                checked
                onChange={(event) => {
                  const available = event.currentTarget.checked
                  listeners.forEach((listener) => listener({ type: "available", ipc: "ssh", available }))

                  if (available) publish("ssh")
                }}
              />
              SSH plugin
            </label>
            <Show when={store.ssh.servers.some((item) => !item.saved && item.stage === "connecting")}>
              <button
                type="button"
                onClick={() => {
                  setSsh({ saved: true, stage: "ready", http: { url: input.server, password: "ssh-1" } })
                  publish("ssh")
                }}
              >
                Finish SSH connection
              </button>
            </Show>
            {/* askpass accepts the answer before ssh rejects the key and asks for the account password. */}
            <Show when={store.passphraseAnswered}>
              <button
                type="button"
                onClick={() => {
                  setSsh({ stage: "connecting", prompt: undefined })
                  publish("ssh")
                }}
              >
                Clear SSH passphrase prompt
              </button>
              <button
                type="button"
                onClick={() => {
                  setSsh({
                    stage: "authentication",
                    prompt: { id: "account", text: "dev@key-fallback's password:", confirm: false },
                  })
                  publish("ssh")
                }}
              >
                Request SSH account password
              </button>
            </Show>
            {/* The SSH tunnel dropping, which only main notices. */}
            <Show when={input.ssh}>
              <button
                type="button"
                onClick={() => {
                  setSsh({ stage: "disconnected" })
                  publish("ssh")
                }}
              >
                Drop SSH tunnel
              </button>
              {/* A background reconnect that needs a password, as main reports it to every window. */}
              <button
                type="button"
                onClick={() => {
                  setSsh({ stage: "authentication" })
                  publish("ssh")
                }}
              >
                Require SSH sign-in
              </button>
              {/* The remote server answering with a version this app does not support. */}
              <button
                type="button"
                onClick={() => {
                  setSsh({ stage: "incompatible" })
                  publish("ssh")
                }}
              >
                Report incompatible SSH server
              </button>
              <output aria-label="SSH connects">{store.connects}</output>
            </Show>
            <Show when={input.hold}>
              <button type="button" onClick={() => held.resolve()}>
                Load held storage
              </button>
            </Show>
          </div>
          <Interface />
        </AppBaseProviders>
      </PlatformProvider>
    )
  }, root)
}

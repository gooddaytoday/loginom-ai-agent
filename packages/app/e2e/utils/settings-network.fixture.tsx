import { createMemoryHistory, MemoryRouter } from "@solidjs/router"
import { render } from "solid-js/web"
import { AppBaseProviders, AppInterface } from "../../src/app"
import { loadInitialLocale } from "../../src/runtime/i18n/language"
import { PlatformProvider, type Platform } from "../../src/runtime/platform/platform"
import type { Bridge } from "@opencode/plugin/gui/host"
import { ServerConnection } from "../../src/runtime/server/registry"

const root = document.getElementById("root")

const query = new URLSearchParams(location.search)

const url = query.get("server")

if (!root || !url) throw new Error("Missing network settings fixture root or server")

const history = createMemoryHistory()

history.set({ value: "/settings", replace: true, scroll: false })

const server: ServerConnection.Sidecar = { type: "sidecar", variant: "base", displayName: "Loginom AI Agent", http: { url } }

const lock = query.get("lock")

const calls: string[] = []

/** The main process of Desktop as far as this page needs it: the writer of the administrator's file. */
const bridge: Bridge = {
  packaged: false,
  async call(request) {
    if (request.ipc === "loginom-gui.app-restart") return void (document.documentElement.dataset.restarted = "true")

    if (request.ipc !== "loginom-gui.network-lock") throw new Error("Unexpected fixture action")
    calls.push(JSON.stringify(request.input))
    document.documentElement.dataset.lockCalls = calls.join("\n")

    // The system window stays open.
    if (lock === "waiting") return new Promise(() => undefined)

    if (lock !== "manual") return { status: lock }

    return {
      status: "manual",
      file: "/etc/loginom-ai-agent/policy.json",
      text: JSON.stringify({ network: "closed", allowed: ["https://loginom.example"] }, null, 2),
    }
  },
  subscribe: async (ipc) => ({ available: ipc === "loginom-gui.network-lock" || ipc === "loginom-gui.app-restart" }),
  on: () => () => undefined,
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

const platform: Platform = {
  ...(lock && { plugins: bridge }),
  platform: "desktop",
  os: "windows",
  windowID: "settings-network-test",
  openDirectoryPickerDialog: async () => null,
  openExternal: () => undefined,
  notify: async () => undefined,
  restart: async () => undefined,
}

const locale = await loadInitialLocale()

render(
  () => (
    <PlatformProvider value={platform}>
      <AppBaseProviders locale={locale}>
        <AppInterface
          servers={[server]}
          router={(props) => <MemoryRouter {...props} history={history} />}
        />
      </AppBaseProviders>
    </PlatformProvider>
  ),
  root,
)

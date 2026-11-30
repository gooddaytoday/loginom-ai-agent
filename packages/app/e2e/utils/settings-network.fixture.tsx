import { createMemoryHistory, MemoryRouter } from "@solidjs/router"
import { render } from "solid-js/web"
import { AppBaseProviders, AppInterface } from "../../src/app"
import { loadInitialLocale } from "../../src/runtime/i18n/language"
import { PlatformProvider, type Platform } from "../../src/runtime/platform/platform"
import { ServerConnection } from "../../src/runtime/server/registry"

const root = document.getElementById("root")

const query = new URLSearchParams(location.search)

const url = query.get("server")

if (!root || !url) throw new Error("Missing network settings fixture root or server")

const history = createMemoryHistory()

history.set({ value: "/settings", replace: true, scroll: false })

const server: ServerConnection.Sidecar = { type: "sidecar", variant: "base", displayName: "Loginom AI Agent", http: { url } }

const platform: Platform = {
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

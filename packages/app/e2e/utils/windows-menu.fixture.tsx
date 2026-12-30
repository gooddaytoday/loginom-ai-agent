import { MemoryRouter, createMemoryHistory } from "@solidjs/router"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { Bridge, BridgePluginGui } from "@opencode/plugin/gui/host"
import { AppBaseProviders, AppInterface } from "../../src/app"
import { PlatformProvider, type Platform } from "../../src/runtime/platform/platform"

// The app on a Windows desktop platform, so the titlebar shows the app menu. Menu actions are listed in an output.
// `path` opens a route other than Home. `holdOpen` records an opened path but never answers, like an editor that keeps
// the launch running until it exits. `save` answers the save dialog; asked file names are listed in an output.
export function mount(input: { server: string; path?: string; os?: "macos"; openApps?: boolean; holdOpen?: boolean; save?: "written" | "cancelled" }) {
  const root = document.getElementById("root")

  if (!root) throw new Error("Missing fixture root")
  const history = createMemoryHistory()

  if (input.path) history.set({ value: input.path, replace: true })
  render(() => {
    const [store, setStore] = createStore<{
      actions: string[]
      opened: { path: string; app?: string }[]
      saved: string[]
      trafficLights?: { x: number; y: number }
    }>({
      actions: [],
      opened: [],
      saved: [],
    })

    const unused = async () => {
      throw new Error("Unexpected fixture action")
    }

    const bundle = localStorage.getItem("opencode.e2e.desktop-plugin")
    const plugin: BridgePluginGui | undefined = bundle ? JSON.parse(bundle) : undefined

    const bridge: Bridge = {
      packaged: false,
      call: unused,
      subscribe: async () => ({ available: false }),
      on: () => () => undefined,
      embed: () => undefined,
      capture: async () => undefined,
      runMenubarItem: () => undefined,
      configure: () => undefined,
      pluginGuis: async () => ({ plugins: plugin ? [plugin] : [], reserved: [] }),
      manager: {
        list: async () => [],
        enable: async () => undefined,
        disable: async () => undefined,
        reload: async () => undefined,
      },
    }

    const platform: Platform = {
      platform: "desktop",
      os: input.os ?? "windows",
      windowID: "windows-menu-test",
      openExternal: () => undefined,
      openDirectoryPickerDialog: async () => null,
      notify: async () => undefined,
      restart: unused,
      plugins: bridge,
      runDesktopMenuAction: (action) => setStore("actions", (actions) => [...actions, action]),
      setTrafficLightsPosition: async (position) => void setStore("trafficLights", { x: position.x, y: position.y }),
    }

    if (input.save)
      platform.saveFile = async (options) => {
        setStore("saved", (saved) => [...saved, options.defaultPath ?? ""])

        return input.save === "written"
      }

    if (input.openApps) {
      platform.checkAppExists = async (app) => app === "Visual Studio Code" || app === "code"
      platform.openPath = (path, app) => {
        setStore("opened", (opened) => [...opened, { path, app }])

        return input.holdOpen ? new Promise<void>(() => undefined) : Promise.resolve()
      }

      platform.revealPath = async () => true
    }

    return (
      <PlatformProvider value={platform}>
        <AppBaseProviders locale="en">
          <output aria-label="Desktop menu actions">{store.actions.join(",")}</output>
          <output aria-label="Opened paths" class="sr-only">
            {JSON.stringify(store.opened)}
          </output>
          <output aria-label="Saved files" class="sr-only">
            {JSON.stringify(store.saved)}
          </output>
          <output aria-label="Traffic lights" class="sr-only">
            {JSON.stringify(store.trafficLights ?? null)}
          </output>
          <AppInterface
            servers={[{ type: "sidecar", variant: "base", displayName: "Local Server", http: { url: input.server } }]}
            router={(props) => <MemoryRouter {...props} history={history} />}
          />
        </AppBaseProviders>
      </PlatformProvider>
    )
  }, root)
}

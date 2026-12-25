import { canHoldProjectRoute, type SettingsServerAvailability } from "./servers/machine"

export type SettingsRootTab =
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "projects"
  | "workspaces"
  | "providers"
  | "models"
  | "extensions"
  | "servers"
  | "experimental"
  | "about"

declare const pluginTab: unique symbol

/** A root page a GUI plugin contributes; the value is its SettingsPage id. */
export type SettingsPluginTab = string & { readonly [pluginTab]: true }

/** Root pages that show one server's settings: the selected server, or the default one. */
export type SettingsServerTab = "projects" | "workspaces" | "providers" | "models" | "extensions"

export type SettingsProjectTab = "general" | "workspaces" | "extensions"

type SettingsViewState = {
  target?: string
  subtab?: "mcps" | "plugins" | "skills" | "lsps"
  searchActivation?: number
}

type SettingsProjectView = { type: "project"; server: string; project: string; tab: SettingsProjectTab }

/** `server` on a root view is the server its per-server pages show; without it they show the default server. */
export type SettingsView = (
  | { type: "root"; tab: SettingsRootTab | SettingsPluginTab; server?: string }
  | SettingsProjectView
) &
  SettingsViewState

/** A view of a page the host owns. */
export type SettingsHostView = ({ type: "root"; tab: SettingsRootTab; server?: string } | SettingsProjectView) &
  SettingsViewState

export type SettingsTransientView = Pick<SettingsView, "target" | "searchActivation">

const rootTabs: Record<SettingsRootTab, true> = {
  general: true,
  appearance: true,
  notifications: true,
  shortcuts: true,
  projects: true,
  workspaces: true,
  providers: true,
  models: true,
  extensions: true,
  servers: true,
  experimental: true,
  about: true,
}

const projectTabs: Record<SettingsProjectTab, true> = {
  general: true,
  workspaces: true,
  extensions: true,
}

const subtabs: Record<NonNullable<SettingsView["subtab"]>, true> = {
  mcps: true,
  plugins: true,
  skills: true,
  lsps: true,
}

const hiddenTabs = new Set<string>(["projects", "workspaces", "extensions", "experimental"])

export function isVisibleSettingsTab(tab: string) {
  return !hiddenTabs.has(tab === "plugins" ? "extensions" : tab)
}

/**
 * What the product leaves out of its settings, by the id of the row, the search entry or the command. The code and
 * OpenCode's own window keep all of it; the product also ignores a value saved for a hidden row.
 */
const hiddenSettings = new Set<string>([
  // General
  "settings-workspace-destination",
  // «Сначала план» beside the composer is the product's choice of an agent.
  "settings-show-custom-agents",
  "settings-follow-up-behavior",
  "settings-pinch-zoom",
  "settings-spellcheck",
  "settings-mobile-diff-wrap",
  "settings-background-activity",
  "settings-show-turn-diffs",
  "settings-release-notes",
  // Notifications: the product asks with three switches of its own.
  "settings-notifications-turn-finished",
  "settings-notifications-decision",
  "settings-notifications-errors",
  "settings-sounds-agent",
  "settings-sounds-permissions",
  "settings-sounds-questions",
  "settings-sounds-errors",
  "settings-sounds-interface",
  // Appearance
  "settings-code-font",
  "settings-terminal-font",
  // Shortcuts
  "config.reload",
  "debug.heap",
  "debug.toggle",
  "prompt.mode.normal",
  "prompt.mode.shell",
  "prompt.mode.toggle",
  "session.branch.choose",
  "session.location.cycle",
  "session.location.select",
  "tab.closeSession",
  "usage.view",
])

export function isHiddenSetting(id: string) {
  return hiddenSettings.has(id)
}

export function parseSettingsView(
  search: string,
  transient?: SettingsTransientView,
  pluginTabs?: ReadonlySet<string>,
): SettingsView {
  const params = new URLSearchParams(search)
  const tab = params.get("tab") ?? "general"
  if (!isVisibleSettingsTab(tab)) return { type: "root", tab: "general", ...transient }

  const server = params.get("server") ?? undefined
  const project = params.get("project")
  const subtab = params.get("subtab")
  const nested = subtab && isSubtab(subtab) && tab === "extensions" ? subtab : undefined

  if (project && server && isProjectTab(tab))
    return { type: "project", server, project, tab, subtab: nested, ...transient }

  // Links to a server's own page, which the Servers page replaced, name a server without a tab.
  if (!project && server && !params.has("tab")) return { type: "root", tab: "servers", server, ...transient }

  // The desktop's Plugins page is now the Plugins tab of Extensions, so links to it and `layout.settings("plugins")`
  // land there.
  if (!project && tab === "plugins") return { type: "root", tab: "extensions", server, subtab: "plugins", ...transient }

  if (!project && isRootTab(tab))
    return { type: "root", tab, server, subtab: nested === "lsps" ? undefined : nested, ...transient }

  if (!project && pluginTabs && isPluginTab(tab, pluginTabs))
    return { type: "root", tab, server, subtab: undefined, ...transient }

  return { type: "root", tab: "general", ...transient }
}

export function settingsViewUrl(view: SettingsView) {
  const params = new URLSearchParams()

  if (view.server) params.set("server", view.server)

  if (view.type === "project") params.set("project", view.project)

  // A server without a tab names the Servers page, so a root view with a server always names its tab.
  if (view.tab !== "general" || (view.type === "root" && view.server)) params.set("tab", view.tab)

  if (view.tab === "extensions" && view.subtab) params.set("subtab", view.subtab)
  const search = params.toString()

  return search ? `/settings?${search}` : "/settings"
}

type RedirectServer = { key: string; availability: SettingsServerAvailability["status"] }

/** Where a view must go when the server it names is gone, or a project's server is unavailable. */
export function settingsViewRedirect(input: {
  view: SettingsView
  /** False while the saved, WSL, and SSH server lists load; a restored route waits for them. */
  loaded: boolean
  servers: readonly RedirectServer[]
}): SettingsView | undefined {
  const view = input.view

  if (!view.server || !input.loaded) return
  const server = input.servers.find((item) => item.key === view.server)

  if (view.type === "root") return server ? undefined : { ...view, server: undefined }

  if (!server) return { type: "root", tab: "general" }

  // A signed-out or unreachable server has no project to show; the Servers page shows why and offers a retry.
  if (!canHoldProjectRoute(server.availability)) return { type: "root", tab: "servers", server: server.key }
}

export function isRootTab(value: string): value is SettingsRootTab {
  return Object.hasOwn(rootTabs, value)
}

/** Host tabs and the legacy Plugins route win over a plugin page with the same id. */
export function isReservedSettingsTab(value: string) {
  return isRootTab(value) || value === "plugins"
}

export function isPluginTab(value: string, tabs: ReadonlySet<string>): value is SettingsPluginTab {
  return !isReservedSettingsTab(value) && tabs.has(value)
}

export function isProjectTab(value: string): value is SettingsProjectTab {
  return Object.hasOwn(projectTabs, value)
}

function isSubtab(value: string): value is NonNullable<SettingsView["subtab"]> {
  return Object.hasOwn(subtabs, value)
}

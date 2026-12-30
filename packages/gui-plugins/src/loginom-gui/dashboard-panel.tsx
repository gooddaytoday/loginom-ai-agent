import { dashboardPageTool, readDashboardPage } from "@loginom-ai-agent/loginom-agent/dashboard-page"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { LinkHandler, Panel, type Link, type MountedSession, type PanelTab, type Plugin } from "@opencode/plugin/gui"
import { createMemo, Show } from "solid-js"
import { FileView } from "../file/contract"
import type definition from "./index"

const prefix = "dashboard:"

/** The dashboards made in these messages, in order. One made again keeps its file, so its last title counts. */
export function dashboardPages(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) =>
    message.type !== "assistant"
      ? []
      : message.content.flatMap((part) =>
          part.type === "tool" && part.name === dashboardPageTool && part.state.status === "completed"
            ? (readDashboardPage(part.state.metadata) ?? [])
            : [],
        ),
  )
}

/** Opens a dashboard as wide as the chat allows, from its card and from the link in the answer alike. */
export function registerDashboardPanel(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const view = ctx.use(FileView)
  const tabs = new Map<string, PanelTab>()
  const find = (session: MountedSession, path: string) =>
    dashboardPages(session.server.data.session.message.list(session.id)).findLast((page) => page.path === path)

  ctx.add(Panel, {
    id: "dashboard-page",
    region: "side",
    // The page draws no wider than 1120 px. The host keeps the chat at its smallest width and remembers a drag for
    // dashboards alone, so the person's layout for other files stays.
    width: 1160,
    list: (input) =>
      input.open
        .filter((id) => id.startsWith(prefix))
        .map((id) => {
          const title = find(input.session, id.slice(prefix.length))?.title ?? id.slice(prefix.length)
          const key = JSON.stringify([id, title])
          const tab = tabs.get(key) ?? { id, title }
          tabs.set(key, tab)

          return tab
        }),
    focus: (input) => void input.screen.file.sync(input.tab.id.slice(prefix.length), { silent: true }),
    close: (input) => input.screen.file.unwatch(input.tab.id.slice(prefix.length)),
    render(props) {
      const files = createMemo(() => {
        const live = view()

        return live.status === "active" ? live.value : undefined
      })

      return (
        <Show when={files()} keyed>
          {(files) => (
            <files.View session={props.session} screen={props.screen} path={props.tab.id.slice(prefix.length)} />
          )}
        </Show>
      )
    },
  })

  // A narrow window shows one view at a time, and the files plugin already gives a page all of it.
  const dashboard = (link: Link) => {
    const session = ctx.sessions.current()

    if (!session || ctx.layout.narrow() || view().status !== "active" || link.base) return

    if (link.session && link.session.key !== session.key) return
    const path = link.href.replace(/^\.\//, "")

    return find(session, path) && { session, path }
  }

  ctx.add(LinkHandler, {
    priority: 1,
    match: (link) => !!dashboard(link),
    exists: (link) => ctx.screen.current()?.file.exists(link.href) ?? false,
    open(link) {
      const found = dashboard(link)

      if (!found) return
      ctx.layout.open(`${ctx.id}:${prefix}${found.path}`, found.session, { background: link.background })
      // The agent may have made the page again and the person may have moved it, so a copy read before is not enough.
      void ctx.screen.current()?.file.sync(found.path, { force: true, silent: true })
    },
  })
}

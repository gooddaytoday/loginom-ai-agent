import {
  dashboardPageTool,
  readDashboardPage,
  type DashboardPageRecord,
} from "@loginom-ai-agent/loginom-agent/dashboard-page"
import { isFileNotFoundError } from "@opencode/client/promise"
import type { Plugin } from "@opencode/plugin/gui"
import { ToolRenderer } from "@opencode/plugin/gui/builtin"
import { createSignal, onCleanup, Show } from "solid-js"
import { readServerFile } from "./local-package"
import type definition from "./index"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

export function registerDashboardCard(ctx: Context) {
  ctx.add(ToolRenderer, {
    tool: dashboardPageTool,
    get title() {
      return ctx.t("dashboardPage.title")
    },
    separate: true,
    matches: (status, metadata) => status === "completed" && !!readDashboardPage(metadata),
    render: (props) => (
      <Show when={readDashboardPage(props.metadata)} keyed>
        {(page) => <DashboardCard ctx={ctx} page={page} sessionKey={props.sessionKey} />}
      </Show>
    ),
  })
}

function DashboardCard(props: { ctx: Context; page: DashboardPageRecord; sessionKey?: string }) {
  const { ctx } = props
  const [saving, setSaving] = createSignal(false)
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  const session = () => {
    const current = ctx.sessions.current()
    return current?.key === props.sessionKey ? current : undefined
  }

  const open = () => {
    const current = session()
    // The base makes this the page in the conversation's folder, never a search by name.
    if (current) ctx.links.open({ href: props.page.path, base: "", session: current })
  }

  const save = async () => {
    const current = session()
    if (!current || saving()) return
    setSaving(true)

    try {
      const path = `${current.directory}/${props.page.path}`
      const file = await readServerFile(current.server.client, { path }, lifetime.signal)
      await ctx.system.save({ name: file.name, content: await file.text() })
    } catch (error) {
      if (lifetime.signal.aborted) return
      const title = isFileNotFoundError(error) ? "dashboardPage.fileGone" : "dashboardPage.saveFailed"
      ctx.toast.show({ title: ctx.t(title), variant: "error" })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="group"
      aria-label={props.page.title}
      class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-v2-border-border-muted p-3"
    >
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="text-12-regular text-v2-text-text-muted">{ctx.t("dashboardPage.title")}</span>
        <span class="wrap-anywhere text-13-medium">{props.page.title}</span>
        <Show when={props.page.partial}>
          <span class="text-12-regular text-v2-text-text-muted">{ctx.t("dashboardPage.partial")}</span>
        </Show>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <ctx.ui.Button variant="contrast" onClick={open}>{ctx.t("dashboardPage.open")}</ctx.ui.Button>
        <ctx.ui.Button variant="neutral" disabled={saving()} onClick={() => void save()}>
          {ctx.t("dashboardPage.save")}
        </ctx.ui.Button>
      </div>
    </div>
  )
}

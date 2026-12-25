import {
  dashboardPageTool,
  readDashboardPage,
  type DashboardPageRecord,
} from "@loginom-ai-agent/loginom-agent/dashboard-page"
import { isFileNotFoundError } from "@opencode/client/promise"
import type { MountedSession, Plugin } from "@opencode/plugin/gui"
import { TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { safeName } from "./folders"
import { readServerFile } from "./local-package"
import type definition from "./index"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

export function registerDashboardCard(ctx: Context) {
  // At the end of the turn, where it stays in sight: the steps of a finished turn are folded away.
  ctx.add(TurnResultRenderer, {
    render(props) {
      const page = createMemo(() =>
        props.messages
          .flatMap((message) => message.content)
          .flatMap((part) =>
            part.type === "tool" && part.name === dashboardPageTool && part.state.status === "completed"
              ? (readDashboardPage(part.state.metadata) ?? [])
              : [],
          )
          .at(-1),
      )

      return (
        <Show when={page()} keyed>
          {(page) => <DashboardCard ctx={ctx} page={page} session={props.session} />}
        </Show>
      )
    },
  })
}

function DashboardCard(props: { ctx: Context; page: DashboardPageRecord; session: MountedSession }) {
  const { ctx } = props
  const [saving, setSaving] = createSignal(false)
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  // The base makes this the page in the conversation's folder, never a search by name.
  const open = () => ctx.links.open({ href: props.page.path, base: "", session: props.session })

  const save = async () => {
    if (saving()) return
    setSaving(true)

    try {
      const path = `${props.session.directory}/${props.page.path}`
      const file = await readServerFile(props.session.server.client, { path }, lifetime.signal)
      const saved = await ctx.system.save({ name: `${safeName(props.page.title)}.html`, content: await file.text() })

      // A browser shows its own downloads and does not tell whether the person kept the file.
      if (saved && ctx.desktop) ctx.toast.show({ variant: "success", title: ctx.t("dashboardPage.saved") })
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
      class="my-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-v2-border-border-muted p-3"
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

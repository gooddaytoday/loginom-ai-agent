import { Command, createKeyed, type Plugin } from "@opencode/plugin/gui"
import { showToast } from "@opencode/ui/toast"
import { onCleanup } from "solid-js"
import { LoginomWindow, type WindowFeedback } from "./contract"
import type definition from "./index"
import { Windows } from "./package-window-rpc"
import { profileService } from "./profile-service"
import { windowTarget } from "./window-request"

const PendingSession = Symbol("pending session")

export function showWindowFeedback(ctx: Parameters<Plugin.Setup<typeof definition>>[0], result: typeof WindowFeedback.Type) {
  const messages = []

  if (result.layout) messages.push(ctx.t(`window.${result.layout}`))

  if (result.focus !== "focused") messages.push(ctx.t(`window.${result.focus}`))

  if (messages.length) showToast({ title: ctx.t("window.show"), description: messages.join(" ") })
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  if (!ctx.desktop) return
  const live = ctx.use(LoginomWindow)

  const ipc = () => {
    const current = live()

    if (current.status === "active") return current.value
  }

  const session = () => {
    const current = ctx.sessions.current()

    return current?.server.builtin ? current : undefined
  }

  const sessionKey = () => {
    const current = session()

    return current?.pending ? PendingSession : current?.id
  }

  const target = () => windowTarget(session())

  createKeyed(live, (window) => {
    const track = (id: string | false | null) => void window.track(id, { signal: ctx.signal }).catch(() => undefined)
    createKeyed(sessionKey, (id) => track(id === PendingSession ? false : id), { otherwise: () => track(null) })
  })

  // «Открыть чат» in the panel of the Loginom window. Every window of the application hears it, one answers.
  async function openChat(sessionID: string) {
    const chosen = await ipc()
      ?.front(sessionID, { signal: ctx.signal })
      .catch(() => false)

    const server = profileService(ctx)

    if (chosen && server && !ctx.signal.aborted) ctx.tabs.open({ server: server.id, id: sessionID }, { focus: true })
  }

  createKeyed(
    () => profileService(ctx)?.client,
    (client) => {
      onCleanup(client.rpc(Windows).events.on("openChat", ({ data }) => void openChat(data.sessionID)))
    },
  )
  ctx.add(
    Command,
    (): Command => ({
      id: "show-window",
      title: ctx.t("window.show"),
      section: "session",
      enabled: !!ipc() && !!target(),
      async run() {
        const current = target()

        if (!current) return

        const result = await ipc()
          ?.show(current, { signal: ctx.signal })
          .catch((): typeof WindowFeedback.Type => ({ focus: "manual" }))

        const active = target()

        if (
          ctx.signal.aborted ||
          !result ||
          !active ||
          active.sessionID !== current.sessionID ||
          active.location.directory !== current.location.directory ||
          active.location.workspaceID !== current.location.workspaceID
        )
          return

        showWindowFeedback(ctx, result)
      },
    }),
  )
}

export default setup

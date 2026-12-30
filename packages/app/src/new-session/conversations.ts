import { createMemo } from "solid-js"
import { useQuery } from "@tanstack/solid-query"
import { BuiltinSlot, type NavigationSession } from "@opencode/plugin/gui/builtin"
import { homeSessionsQuery } from "../home/sessions/queries"
import { usePluginHost } from "@/runtime/plugin/host"
import { useServer } from "@/runtime/server/current"
import { useLanguage } from "@/runtime/i18n/language"
import { sessionLabel } from "@/session/title"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { sessionStatus } from "@/shell/layout/project-avatar-state"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"
import { workedAt } from "./worked-at"
import { mergeSidebarSessions } from "@/shell/titlebar/sidebar-sessions"

// The sidebar's inventory for the draft screen, which must not depend on the sidebar being mounted.
export function createNewSessionConversations() {
  const server = useServer()
  const language = useLanguage()
  const settings = useSettings()
  const actions = createProjectSessionActions()
  const host = usePluginHost()

  // Only a start screen that fills the slot lists them; the stock draft asks the server for nothing.
  const wanted = () => host.items(BuiltinSlot).some((item) => item.value.at === "session.new.below")

  const query = useQuery(() => ({
    ...homeSessionsQuery(server.conn, server.ctx),
    enabled: wanted() && server.ctx.sdk.connection.status() === "connected",
  }))

  // `data` is read only after a success: reading it earlier suspends the draft page.
  const sessions = createMemo(() =>
    // A failed load still leaves the screen its question and the conversations the window already knows.
    query.isSuccess || query.isError
      ? server.ctx.data.session.apply(
          mergeSidebarSessions(query.isSuccess ? query.data() : [], server.ctx.data.session.known()),
        )
      : undefined,
  )

  const directory = (session: NonNullable<ReturnType<typeof sessions>>[number]) =>
    server.ctx.projects.forSession(session)?.worktree ?? session.location.directory

  return {
    conversations: (): readonly NavigationSession[] | undefined =>
      sessions()?.map((session) => ({
        id: session.id,
        title: sessionLabel(session, server.conn.type === "sidecar" ? language.t("command.session.new") : undefined),
        directory: directory(session),
        created: session.time.created,
        updated: workedAt(session.time),
        hiddenProject: !!server.ctx.data.project.get(session.projectID)?.experimental?.hidden,
        active: false,
        get activity() {
          const status = sessionStatus(server.ctx, session.id, {
            root: true,
            autoApprove: settings.permissions.autoApproves(
              projectSettingsKey(server.ctx.sdk.scope, session.projectID),
            ),
            snapshot: session,
          })

          return status === "running" || status === "input" ? status : ("idle" as const)
        },
      })),
    openSession(id: string) {
      const session = sessions()?.find((item) => item.id === id)

      if (session) actions.openProjectSession(server.conn, directory(session), session)
    },
  }
}

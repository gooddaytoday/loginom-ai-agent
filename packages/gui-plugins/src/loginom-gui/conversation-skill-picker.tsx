import {
  ConversationSkillRpc,
  skillDraftMarker,
  skillDraftPrompt,
  type ConversationSkillDraft,
} from "@loginom-ai-agent/loginom-agent/conversation-skill"
import type { OpenCodeClient, SessionInfo } from "@opencode/client/promise"
import { createKeyed, usePlugin, type ServerRef } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { SessionMessage } from "@opencode/schema/session-message"
import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { acceptsConversationDraft, conversationDraftRequestFor, type ConversationDraftRequest } from "./catalog-machine"
import type definition from "./index"
import { conversationSkillOutcome } from "./machine"

const pickerLimit = 6
const pageSize = 20

async function eligible(client: OpenCodeClient, session: SessionInfo, signal: AbortSignal) {
  if (session.parentID || session.time.archived || (session.time.busy ?? 0) > (session.time.idle ?? 0)) return false
  if (session.outcome === "succeeded") return true

  const { data } = await client.message.list({ sessionID: session.id, type: "assistant", limit: 1 }, { signal })
  return data.some((message) => message.type === "assistant" && !!message.time.completed)
}

async function conversations(client: OpenCodeClient, directory: string | undefined, signal: AbortSignal) {
  const { project } = await client.location.get(directory ? { location: { directory } } : {}, { signal })
  const rpc = client.rpc(ConversationSkillRpc)
  const availability = new Map<string, Promise<{ available: boolean }>>()
  const available = ({ directory }: SessionInfo["location"]) => {
    const current = availability.get(directory)
    if (current) return current
    const result = rpc.available({}, { location: { directory }, signal })
    availability.set(directory, result)
    return result
  }
  const selected: SessionInfo[] = []
  let cursor: Awaited<ReturnType<OpenCodeClient["session"]["list"]>>["cursor"]["next"]

  do {
    const page = await client.session.list(
      cursor ? { cursor, limit: pageSize } : { project: project.id, parentID: null, archived: false, limit: pageSize },
      { signal },
    )
    const completed = await Promise.all(
      page.data.map(async (session) => {
        if ((await eligible(client, session, signal)) && (await available(session.location)).available) return session
      }),
    )
    selected.push(...completed.filter((session) => session !== undefined))
    cursor = page.data.length === pageSize ? page.cursor.next : undefined
  } while (cursor && selected.length < pickerLimit)

  return selected.slice(0, pickerLimit)
}

async function prepareDraft(client: OpenCodeClient, source: SessionInfo, displayText: string, signal: AbortSignal) {
  const current = await client.session.get({ sessionID: source.id }, { signal })
  if (current.projectID !== source.projectID || !(await eligible(client, current, signal)))
    throw new Error("Conversation is no longer available for drafting")

  // Once a copy is requested, keep the request alive across navigation so we can remove it.
  const { sessionID } = await client.rpc(ConversationSkillRpc).fork(
    { sessionID: source.id },
    {
      location: current.location,
      headers: { "x-opencode-session": source.id },
      signal: AbortSignal.timeout(30_000),
    },
  )

  try {
    const id = SessionMessage.ID.create()
    await client.session.prompt(
      {
        id,
        sessionID,
        text: skillDraftPrompt,
        metadata: { [skillDraftMarker]: true, displayText, comments: [], attachments: [] },
      },
      { signal },
    )
    await client.experimental.session.wait({ sessionID }, { signal })
    const { data } = await client.message.list({ sessionID, order: "desc", limit: 200 }, { signal })
    const result = conversationSkillOutcome(data.toReversed(), id)

    if (result.kind !== "ready") throw new Error("The model did not prepare a skill draft")

    return result.draft
  } finally {
    await client.session.remove({ sessionID }, { signal: AbortSignal.timeout(30_000) })
  }
}

export function ConversationSkillPicker(props: {
  profileServer: ServerRef | undefined
  openDraft: (draft: ConversationSkillDraft, title: string) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const { router } = builtinContext(ctx)
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())
  const signal = AbortSignal.any([lifetime.signal, ctx.signal])
  const [request, setRequest] = createSignal<ConversationDraftRequest>({ kind: "idle" })
  const target = createMemo(
    () => {
      const workspace = router.workspace()
      const server = workspace ? ctx.servers.get(workspace.server) : props.profileServer
      if (!server?.connected) return

      const directory = workspace?.directory || server.data.location.default().directory || undefined
      return { client: server.client, server: server.id, directory }
    },
    undefined,
    {
      equals: (left, right) =>
        left?.client === right?.client && left?.server === right?.server && left?.directory === right?.directory,
    },
  )
  const currentRequest = () => conversationDraftRequestFor(request(), target())

  createKeyed(target, (scope) => {
    onCleanup(() => {
      const current = request()
      if (current.kind === "pending" && current.attempt.scope === scope) current.attempt.controller.abort()
    })
  })
  const [items, { refetch }] = createResource(target, ({ client, directory }) =>
    conversations(client, directory, AbortSignal.any([signal, AbortSignal.timeout(15_000)])).catch(() => undefined),
  )
  const visibleItems = () => (items.state === "ready" ? items.latest : undefined)
  const formatDate = new Intl.DateTimeFormat(ctx.locale.locale(), { dateStyle: "medium" })

  async function pick(session: SessionInfo) {
    const scope = target()
    if (!scope || currentRequest().kind === "pending") return

    const attempt = { scope, controller: new AbortController() }
    const active = () => !signal.aborted && acceptsConversationDraft(request(), attempt, target())
    setRequest({ kind: "pending", attempt })

    try {
      const draft = await prepareDraft(
        scope.client,
        session,
        t("conversationSkill.request"),
        AbortSignal.any([signal, attempt.controller.signal, AbortSignal.timeout(180_000)]),
      )
      if (!active()) return

      setRequest({ kind: "idle" })
      props.openDraft(draft, session.title || t("conversationSkill.untitled"))
    } catch {
      if (active()) setRequest({ kind: "failed", attempt })
    }
  }

  return (
    <>
      <h2 class="font-medium">{t("conversationSkill.pick")}</h2>
      <Show when={items.loading}>
        <p role="status" class="text-sm text-v2-text-text-muted">
          {t("conversationSkill.loading")}
        </p>
      </Show>
      <Show when={!items.loading && (!target() || !visibleItems())}>
        <div class="flex flex-wrap items-center gap-2">
          <p role="status" class="text-sm text-v2-text-text-muted">
            {t("conversationSkill.listFailed")}
          </p>
          <ui.Button onClick={() => void refetch()}>{t("conversationSkill.retry")}</ui.Button>
        </div>
      </Show>
      <Show when={!items.loading && target() && visibleItems()}>
        {(sessions) => (
          <Show
            when={sessions().length}
            fallback={<p class="text-sm text-v2-text-text-muted">{t("conversationSkill.empty")}</p>}
          >
            <ul class="flex flex-col gap-2">
              <For each={sessions()}>
                {(session) => (
                  <li>
                    <button
                      type="button"
                      class="flex w-full items-center justify-between gap-2 rounded-md border border-v2-border-border-muted px-3 py-2 text-start text-sm hover:bg-v2-background-bg-layer-02 disabled:opacity-60"
                      disabled={currentRequest().kind === "pending"}
                      onClick={() => void pick(session)}
                    >
                      <span class="min-w-0 wrap-anywhere">
                        <strong class="block font-medium">{session.title || t("conversationSkill.untitled")}</strong>
                        <span class="block text-xs text-v2-text-text-muted">
                          {formatDate.format(session.time.updated)}
                        </span>
                      </span>
                      <span class="shrink-0">{t("conversationSkill.choose")}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <Show when={currentRequest().kind === "pending"}>
        <p role="status" class="text-sm text-v2-text-text-muted">
          {t("conversationSkill.waiting")}
        </p>
      </Show>
      <Show when={currentRequest().kind === "failed"}>
        <p role="alert" class="text-sm text-v2-state-fg-error">
          {t("conversationSkill.failed")}
        </p>
      </Show>
    </>
  )
}

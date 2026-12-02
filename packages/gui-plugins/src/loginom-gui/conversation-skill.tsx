import {
  ConversationSkillRpc,
  readSkillDraft,
  skillDraftMarker,
  skillDraftPrompt,
  skillDraftTool,
  type ConversationSkillDraft,
} from "@loginom-ai-agent/loginom-agent/conversation-skill"
import { createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, ToolRenderer } from "@opencode/plugin/gui/builtin"
import { SessionMessage } from "@opencode/schema/session-message"
import { createResource, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"
import { conversationSkillOutcome, transitionConversationSkill, type ConversationSkillRequest } from "./machine"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

type OpenDraft = (draft: ConversationSkillDraft) => void

export function registerConversationSkill(ctx: Context, openDraft: OpenDraft) {
  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render(input) {
      return (
        <Show when={input.active && input.session.visit} keyed>
          {(_visit) => <FromConversation ctx={ctx} session={input.session} busy={input.busy} openDraft={openDraft} />}
        </Show>
      )
    },
  })

  ctx.add(ToolRenderer, {
    tool: skillDraftTool,
    get title() {
      return ctx.t("conversationSkill.ready")
    },
    separate: true,
    matches: (status, metadata) => status === "completed" && !!readSkillDraft(metadata[skillDraftMarker]),
    render(props) {
      return (
        <Show when={readSkillDraft(props.metadata[skillDraftMarker])} keyed>
          {(draft) => (
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-v2-border-border-muted p-3">
              <span class="min-w-0 wrap-anywhere text-13-medium">{draft.name}</span>
              <ctx.ui.Button onClick={() => openDraft(draft)}>{ctx.t("conversationSkill.review")}</ctx.ui.Button>
            </div>
          )}
        </Show>
      )
    },
  })
}

function FromConversation(props: {
  ctx: Context
  session: MountedSession
  busy: boolean
  openDraft: OpenDraft
}) {
  const { ctx } = props
  const [request, setRequest] = createSignal<ConversationSkillRequest>({ kind: "idle" })
  const lifetime = new AbortController()

  onCleanup(() => lifetime.abort())

  const dispatch = (event: Parameters<typeof transitionConversationSkill>[1]) =>
    setRequest((state) => transitionConversationSkill(state, event))

  const messages = () => props.session.server.data.session.message.list(props.session.id)
  const hasAnswer = () => messages().some((message) => message.type === "assistant" && !!message.time.completed)
  const isChild = () => !!props.session.server.data.session.get(props.session.id)?.parentID

  const [available] = createResource(
    () => hasAnswer() && !isChild() && props.session.server.connected && props.session,
    ({ server, directory }) =>
      server.client.rpc(ConversationSkillRpc).available({}, {
        location: { directory },
        signal: AbortSignal.any([lifetime.signal, ctx.signal, AbortSignal.timeout(15_000)]),
      }).then((result) => result.available, () => false),
  )

  // Loading this action must leave the session and its composer mounted.
  const canDraft = () => available.state === "ready" && available.latest === true
  const usable = () => canDraft() && !props.busy && props.session.server.connected && request().kind !== "waiting"

  createKeyed(
    () => {
      const pending = request()

      if (pending.kind !== "waiting") return

      const result = conversationSkillOutcome(messages(), pending.id)

      if (result.kind !== "waiting") return { id: pending.id, result }
    },
    ({ id, result }) => {
      dispatch({ type: result.kind, id })

      if (result.kind === "ready") props.openDraft(result.draft)
    },
  )

  const generate = async () => {
    if (!usable()) return

    const current = request()
    const id = current.kind === "send-failed" ? current.id : SessionMessage.ID.create()
    const { session } = props
    const signal = AbortSignal.any([lifetime.signal, ctx.signal, AbortSignal.timeout(15_000)])

    dispatch({ type: "sent", id })

    await session.server.client.session.prompt(
      {
        id,
        sessionID: session.id,
        text: skillDraftPrompt,
        metadata: {
          [skillDraftMarker]: true,
          displayText: ctx.t("conversationSkill.request"),
          comments: [],
          attachments: [],
        },
      },
      { signal },
    ).catch(() => {
      if (lifetime.signal.aborted || ctx.signal.aborted) return

      dispatch({ type: "send-failed", id })
    })
  }

  return (
    <Show when={hasAnswer() && !isChild() && canDraft()}>
      <div class="my-2 flex flex-wrap items-center gap-2">
        <ctx.ui.Button disabled={!usable()} onClick={() => void generate()}>
          {ctx.t("conversationSkill.create")}
        </ctx.ui.Button>
        <Show when={request().kind === "waiting"}>
          <span role="status" class="text-13-regular text-v2-text-text-muted">
            {ctx.t("conversationSkill.waiting")}
          </span>
        </Show>
        <Show when={request().kind === "send-failed" || request().kind === "no-draft"}>
          <span role="alert" class="text-13-regular text-v2-state-fg-error">
            {ctx.t("conversationSkill.failed")}
          </span>
        </Show>
      </div>
    </Show>
  )
}

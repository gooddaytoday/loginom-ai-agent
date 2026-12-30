import {
  ConversationSkillRpc,
  readSkillDraft,
  skillDraftMarker,
  skillDraftTool,
  type ConversationSkillDraft,
} from "@loginom-ai-agent/loginom-agent/conversation-skill"
import { type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, ToolRenderer } from "@opencode/plugin/gui/builtin"
import { createMemo, createResource, createSignal, onCleanup, Show } from "solid-js"
import { OwnSkillsRpc } from "@loginom-ai-agent/loginom-agent/own-skills"
import { enableRepeat, repeatDraft, repeatFacts, repeatID } from "./conversation-skill-repeat"
import type definition from "./index"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

type OpenDraft = (draft: ConversationSkillDraft) => void

export function registerConversationSkill(ctx: Context, openDraft: OpenDraft) {
  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render(input) {
      return (
        <Show when={input.active && input.session.visit} keyed>
          {(_visit) => <RepeatAction ctx={ctx} session={input.session} busy={input.busy} />}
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

function RepeatAction(props: { ctx: Context; session: MountedSession; busy: boolean }) {
  const { ctx } = props
  const [request, setRequest] = createSignal<"idle" | "saving" | "failed">("idle")
  const lifetime = new AbortController()

  onCleanup(() => lifetime.abort())

  const isChild = () => !!props.session.server.data.session.get(props.session.id)?.parentID

  const facts = createMemo(() => {
    if (props.busy || isChild() || !props.session.server.connected) return

    return repeatFacts(props.session.server.data.session.message.list(props.session.id))
  })

  const options = () => ({
    location: { directory: props.session.directory },
    signal: AbortSignal.any([lifetime.signal, ctx.signal, AbortSignal.timeout(15_000)]),
  })

  const [stored, actions] = createResource(
    () => {
      const current = facts()

      return current && repeatID(props.session.id, current)
    },
    async (id) => {
      const client = props.session.server.client
      // A dashboard chat has no skills of its own.
      const [{ available }, list] = await Promise.all([
        client.rpc(ConversationSkillRpc).available({}, options()),
        client.rpc(OwnSkillsRpc).list({}, options()),
      ])

      if (!available || !list.scratchAvailable) return

      return { card: list.skills.find((skill) => skill.id === `my.${id}`) }
    },
  )

  // Loading this action must leave the session and its composer mounted.
  const record = () => (stored.state === "ready" ? stored.latest : undefined)

  const enable = async () => {
    const current = facts()

    if (!current || request() === "saving") return

    const id = repeatID(props.session.id, current)
    const draft = repeatDraft(current, (name, files) =>
      files.length === 1
        ? ctx.t("rerun.description", { name, file: files[0]! })
        : ctx.t("rerun.descriptionMany", {
            name,
            files: files.map((file) => ctx.t("rerun.fileName", { file })).join(", "),
          }),
    )
    setRequest("saving")

    const card = await enableRepeat(
      props.session.server.client.rpc(OwnSkillsRpc),
      // Seconds since 1970 is later than any revision already stored.
      { id, draft, revision: record()?.card ? Math.floor(Date.now() / 1000) : undefined },
      options(),
    ).catch(() => undefined)

    if (lifetime.signal.aborted || ctx.signal.aborted) return
    if (card) actions.mutate({ card })
    setRequest(card ? "idle" : "failed")
  }

  return (
    <Show when={facts() && record()}>
      {(found) => (
        <div class="my-2 flex flex-wrap items-center gap-2">
          <Show
            when={found().card?.status !== "enabled"}
            fallback={
              <span role="status" class="text-13-regular text-v2-text-text-muted">
                {ctx.t("rerun.on")}
              </span>
            }
          >
            <ctx.ui.Button
              variant="neutral"
              disabled={request() === "saving" || found().card?.blocked}
              onClick={() => void enable()}
            >
              {ctx.t("rerun.create")}
            </ctx.ui.Button>
          </Show>
          <Show when={request() === "failed"}>
            <span role="alert" class="text-13-regular text-v2-state-fg-error">
              {ctx.t("rerun.failed")}
            </span>
          </Show>
        </div>
      )}
    </Show>
  )
}

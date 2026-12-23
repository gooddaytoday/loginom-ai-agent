import { createKeyed, usePlugin, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot } from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { TextShimmer } from "@opencode/ui/text-shimmer"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"
import { stepActivity } from "./step-activity"
import type { createStepProtection } from "./step-busy"
import { admittedPath, liveWork, workProgress } from "./work-progress"

/**
 * The one live line of the product's conversation: what the agent does now, which step of its plan and how long. The
 * rows above it tell only what is finished, so the warning about hand edits lives here too.
 */
export function registerWorkLine(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  protection: ReturnType<typeof createStepProtection>,
  windowInSight: (sessionID: string) => boolean,
) {
  // A failed call keeps its own row with the warning on it.
  const warned = (session: MountedSession) => {
    const row = protection.row()
    const message = row && session.server.data.session.message.get(session.id, row.messageID)
    const part =
      message?.type === "assistant" ? message.content.find((part) => part.type === "tool" && part.id === row?.toolCallID) : undefined

    return part?.type === "tool" && part.state.status === "error"
  }

  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render: (input) => (
      <>
        <Show when={input.busy}>
          <WorkLine session={input.session} />
        </Show>
        <Show when={protection.active() && windowInSight(input.session.id) && !warned(input.session)}>
          <p role="status" class="flex items-start gap-1.5 pt-1 text-13-regular text-v2-text-text-muted">
            <Icon
              name="outline-hexagonal-warning"
              size="small"
              class="mt-0.5 shrink-0 text-v2-state-fg-warning"
              aria-hidden="true"
            />
            {ctx.t("phase.protected")}
          </p>
        </Show>
      </>
    ),
  })
}

function WorkLine(props: { session: MountedSession }) {
  const ctx = usePlugin<typeof definition>()
  const [now, setNow] = createSignal(Date.now())

  createKeyed(
    () => props.session.key,
    () => {
      const timer = setInterval(() => setNow(Date.now()), 5_000)
      onCleanup(() => clearInterval(timer))
    },
  )

  const text = createMemo(() => {
    const data = props.session.server.data.session
    const id = props.session.id

    // While the agent waits for the person, the question is what they should read.
    if (data.permission.list(id)?.length || data.form.list(id)?.length) return

    const messages = data.message.list(id)
    const last = messages.findLast((message) => message.type === "assistant")

    if (last?.type === "assistant" && last.retry) return

    const progress = workProgress(messages, now())

    if (!progress) return

    const work = liveWork(messages, (tool) => {
      const input = tool.state.status === "streaming" ? {} : tool.state.input
      const artifact = input.artifact_id
      const path = typeof artifact === "string" ? admittedPath(messages, artifact) : undefined

      return stepActivity(ctx, {
        tool: tool.name,
        input: path ? { ...input, path } : input,
        metadata: tool.state.status === "streaming" ? {} : (tool.state.metadata ?? {}),
        running: true,
      })
    })
    const phrase = (() => {
      if (work.kind === "call") return work.text

      if (work.kind === "phase") return ctx.t(work.phase === "waiting" ? "work.waiting" : `phase.${work.phase}`)

      return ctx.t(`work.${work.kind}`)
    })()

    return [
      phrase.replace(/…$/, ""),
      progress.step === undefined ? undefined : ctx.t("work.step", { step: progress.step, total: progress.total }),
      progress.minutes ? ctx.t("work.minutes", { minutes: progress.minutes }) : ctx.t("work.underMinute"),
      work.stalled ? ctx.t("phase.stalled") : undefined,
    ]
      .filter(Boolean)
      .join(" · ")
  })

  return (
    <Show when={text()}>
      {(line) => (
        <p role="status" aria-live="off" class="pt-2 text-13-regular text-v2-text-text-muted">
          <TextShimmer text={line()} active />
        </p>
      )}
    </Show>
  )
}

import { createKeyed, usePlugin, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot } from "@opencode/plugin/gui/builtin"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"
import { workProgress } from "./work-progress"

/** While the agent works: which step of its plan it is on and how long it has been going. */
export function registerWorkLine(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render: (input) => (
      <Show when={input.busy}>
        <WorkLine session={input.session} />
      </Show>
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
    const progress = workProgress(props.session.server.data.session.message.list(props.session.id), now())

    if (!progress) return

    const elapsed = progress.minutes
      ? ctx.t("work.minutes", { minutes: progress.minutes })
      : ctx.t("work.underMinute")

    if (progress.step === undefined) return elapsed

    return `${ctx.t("work.step", { step: progress.step, total: progress.total })} · ${elapsed}`
  })

  return <Show when={text()}>{(line) => <p class="pt-2 text-13-regular text-v2-text-text-muted">{line()}</p>}</Show>
}

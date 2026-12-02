import { Option } from "effect"
import type { Plugin } from "@opencode/plugin/gui"
import { TurnPresentation } from "@opencode/plugin/gui/builtin"
import type definition from "./index"
import { decodeNodeOutput } from "./node-output"
import { completedUpload, decodeFacts, loginomSummaryPhrase, observedManualEdits } from "./step-phrase"

function setup(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  confirmed: (sessionKey: string, id: string) => boolean,
) {
  ctx.add(TurnPresentation, {
    describe(input) {
      if (input.phase === "working") {
        const todos = input.todos.flatMap(({ content, status }) =>
          status === "cancelled" ? [] : [{ content, status }],
        )

        if (!todos.length) return

        const current = todos.findIndex((todo) => todo.status === "in_progress")
        const focus = current >= 0 ? current : todos.findIndex((todo) => todo.status === "pending")
        const start = Math.max(0, Math.min(focus - 1, todos.length - 3))

        return {
          kind: "plan",
          label: ctx.t("turn.plan"),
          items: todos.slice(start, start + 3).map((todo) => ({
            text: todo.content,
            status: todo.status,
            statusLabel: ctx.t(`turn.plan.${todo.status}`),
          })),
        }
      }

      const actions = new Map<string, { messageID: string; partID: string } | undefined>()

      for (const message of input.messages) {
        for (const part of message.content) {
          if (part.type !== "tool" || !part.name.startsWith("loginom_") || part.state.status !== "completed")
            continue

          const metadata = part.state.metadata

          if (metadata?.loginomPending === true || metadata?.isError === true) continue

          const receipt = decodeFacts(metadata?.loginom)
          const phrase = loginomSummaryPhrase(ctx, receipt)

          if (!phrase || actions.has(phrase)) continue

          const output = decodeNodeOutput(metadata?.loginom)

          const facts = Option.getOrUndefined(receipt)

          const staysVisible =
            output?.ports.length ||
            output?.reads.length ||
            completedUpload(facts) ||
            observedManualEdits(facts) ||
            confirmed(input.sessionKey, part.id)

          actions.set(phrase, staysVisible ? undefined : { messageID: message.id, partID: part.id })
        }
      }

      if (!actions.size) return

      const seconds = Math.round(input.durationMs / 1000)
      const number = new Intl.NumberFormat(ctx.locale.locale())

      const duration =
        seconds < 60
          ? ctx.t("turn.duration.seconds", { seconds: number.format(seconds) })
          : ctx.t("turn.duration.minutesSeconds", {
              minutes: number.format(Math.floor(seconds / 60)),
              seconds: number.format(seconds % 60),
            })

      const displayed = [...actions].slice(0, 4)
      const phrases = displayed.map(([phrase]) => phrase)

      if (actions.size > displayed.length) phrases.push("…")

      return {
        kind: "summary",
        label: ctx.t("turn.worked", { duration, actions: phrases.join(", ") }),
        summarizedParts: displayed.flatMap(([, part]) => (part ? [part] : [])),
      }
    },
  })
}

export default setup

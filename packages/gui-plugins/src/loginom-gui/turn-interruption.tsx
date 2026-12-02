import type { Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot } from "@opencode/plugin/gui/builtin"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"

export function registerTurnInterruption(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render(input) {
      const interruption = createMemo(() => {
        const { id, server } = input.session

        const tail = server.data.session.message.list(id).findLast((message) => {
          if (message.type === "user" || message.type === "synthetic")
            return !server.data.session.input.has(id, message.id)

          return (
            message.type === "assistant" ||
            message.type === "idle" ||
            message.type === "shell" ||
            message.type === "compaction"
          )
        })

        if (tail?.type === "idle" && tail.interruption?.reason === "restart") return tail
      })

      const interruptionKey = () => {
        const turn = interruption()

        if (turn) return `${input.session.key}\n${turn.id}`
      }

      return (
        <Show when={interruptionKey()} keyed>
          {(_) => {
            const [status, setStatus] = createSignal<"ready" | "sending" | "sent">("ready")
            const requestID = SessionMessage.ID.create()
            const lifetime = new AbortController()
            onCleanup(() => lifetime.abort())

            const canContinue = () => {
              const session = input.session.server.data.session.get(input.session.id)

              return !!session && !session.parentID
            }

            const ready = () => input.active && !input.busy && input.session.server.connected && status() === "ready"

            const resume = async () => {
              if (!ready() || !canContinue()) return

              setStatus("sending")
              const { id, server } = input.session

              const accepted = await server.client.session
                .prompt(
                  {
                    sessionID: id,
                    id: requestID,
                    text: ctx.t("interruption.prompt"),
                    metadata: { displayText: ctx.t("interruption.promptLabel"), comments: [], attachments: [] },
                  },
                  { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]) },
                )
                .then(
                  () => true,
                  () => false,
                )

              if (lifetime.signal.aborted) return
              setStatus(accepted ? "sent" : "ready")

              if (!accepted) ctx.toast.show({ title: ctx.t("interruption.sendFailed"), variant: "error" })
            }

            return (
              <section class="flex flex-col gap-2 rounded-lg border border-v2-border-border-muted bg-v2-state-bg-danger p-4 text-13-regular text-v2-text-text-base">
                <div role="status" class="flex flex-col gap-2">
                  <h2 class="flex items-center gap-2 text-14-medium text-v2-state-fg-danger">
                    <Icon name="outline-hexagonal-warning" size="small" />
                    {ctx.t("interruption.title")}
                  </h2>
                  <p>{ctx.t("interruption.restart")}</p>
                  <Show when={interruption()?.interruption?.lastKnown}>
                    {(lastKnown) => (
                      <p>
                        {ctx.t("interruption.lastActivity", {
                          time: new Intl.DateTimeFormat(ctx.locale.locale(), {
                            dateStyle: "short",
                            timeStyle: "short",
                          }).format(lastKnown().at),
                        })}
                      </p>
                    )}
                  </Show>
                </div>
                <Show when={canContinue()}>
                  <div>
                    <Button type="button" variant="submit" disabled={!ready()} onClick={() => void resume()}>
                      {ctx.t("interruption.continue")}
                    </Button>
                  </div>
                </Show>
              </section>
            )
          }}
        </Show>
      )
    },
  })
}

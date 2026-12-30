import { attemptsIn, succeeded } from "@loginom-ai-agent/loginom-agent/step-attempts"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { createLatest, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot } from "@opencode/plugin/gui/builtin"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { actionCardFocusClass, holdActionFocus } from "@opencode/ui/focus"
import { Icon } from "@opencode/ui/icon"
import { uuid } from "@opencode/util/uuid"
import { createMemo, onCleanup, Show } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type definition from "./index"
import { WriteOutcomeRpc } from "./step-failure/contracts"
import type { registerStepFailure } from "./step-failure/register"
import { messagePages } from "./step-failure/retry-origin"
import { decodeFacts, loginomStepPhrase } from "./step-phrase"
import { interruptionView, transition, type Event, type State } from "./turn-interruption-machine"

function completedStep(messages: readonly SessionMessageInfo[]) {
  const completed = attemptsIn<SessionMessageAssistantTool>(messages)
    .attempts.filter((attempt) => succeeded(attempt.result))
    .map(({ result }) => result)
    .sort((left, right) => (left.time.completed ?? left.time.created) - (right.time.completed ?? right.time.created))
    .at(-1)

  if (completed?.state.status === "completed") return decodeFacts(completed.state.metadata?.loginom)
}

export function registerTurnInterruption(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  failure: Pick<ReturnType<typeof registerStepFailure>, "contentsToCheck" | "writeAccepted">,
) {
  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render(input) {
      const interruption = createMemo(() => {
        const { id, server } = input.session

        const messages = server.data.session.message.list(id)

        const index = messages.findLastIndex((message) => {
          if (message.type === "user" || message.type === "synthetic")
            return !server.data.session.input.has(id, message.id)

          return (
            message.type === "assistant" ||
            message.type === "idle" ||
            message.type === "shell" ||
            message.type === "compaction"
          )
        })

        const marker = messages[index]

        if (marker?.type === "idle" && marker.interruption?.reason === "restart") return { marker, index }
      })

      const interruptionKey = () => {
        const turn = interruption()

        if (turn) return `${input.session.key}\n${turn.marker.id}`
      }

      const recent = createMemo(() => {
        const turn = interruption()

        if (!turn) return

        const { id, server } = input.session
        const messages = server.data.session.message.list(id)
        const start = messages.findLastIndex((message, index) => index < turn.index && message.type === "idle")

        return { receipt: completedStep(messages.slice(start + 1, turn.index)), bounded: start >= 0 }
      })

      const needsHistory = () => {
        const { id, server } = input.session
        const loaded = recent()

        if (
          loaded &&
          !loaded.bounded &&
          !loaded.receipt &&
          input.active &&
          server.connected &&
          server.data.session.message.more(id)
        )
          return interruptionKey()
      }

      const historical = createLatest(needsHistory, async (key, lifetime) => {
        const { id, server } = input.session
        const markerID = interruption()?.marker.id
        const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12_000)])
        let insideTurn = false

        for await (const page of messagePages(server.client, id, signal, { limit: 100 })) {
          const start = insideTurn ? 0 : page.findIndex((message) => message.id === markerID) + 1

          if (!insideTurn && start === 0) continue
          insideTurn = true
          const end = page.findIndex((message, index) => index >= start && message.type === "idle")
          const receipt = completedStep(page.slice(start, end === -1 ? undefined : end).reverse())

          if (receipt || end >= 0) return { key, receipt }
        }
      })

      const lastStep = () => {
        const older = historical.latest
        const receipt = recent()?.receipt ?? (older?.key === interruptionKey() ? older?.receipt : undefined)

        if (receipt) return loginomStepPhrase(ctx, receipt, { lowercase: true })
      }

      return (
        <Show when={interruptionKey()} keyed>
          {(_) => {
            const [flow, setFlow] = createStore<{ state: State }>({ state: { kind: "ready" } })
            const view = createMemo(() => interruptionView(flow.state))
            const contentsToCheck = () => failure.contentsToCheck(input.session.key)

            const visibleError = () => {
              const error = view().error
              const write = view().blockingFile

              if (error === "check" && write && failure.writeAccepted(input.session.key, write)) return

              return error
            }

            const dispatch = (event: Event) => {
              const next = transition(flow.state, event)

              if (next !== flow.state)
                setFlow(
                  produce((draft) => {
                    draft.state = next
                  }),
                )

              return next
            }

            let card: HTMLElement | undefined
            const lifetime = new AbortController()
            onCleanup(() => {
              // Delivery removes the interruption card from the conversation.
              if (card && card.ownerDocument.activeElement === card && ctx.sessions.current()?.visit === input.session.visit)
                ctx.screen.current()?.composer.focus()
              dispatch({ type: "disposed" })
              lifetime.abort()
            })

            const canContinue = () => {
              const session = input.session.server.data.session.get(input.session.id)

              return !!session && !session.parentID
            }

            const available = () => input.active && !input.busy && input.session.server.connected && canContinue()

            const resume = async () => {
              if (!available() || !view().enabled) return

              const finishFocus = holdActionFocus(card)
              const attempt = uuid()
              const started = dispatch({ type: "start", attempt, requestID: SessionMessage.ID.create() })

              if (started.kind !== "checking") return

              const { id, server } = input.session
              const client = server.client

              const checked = await client
                .rpc(WriteOutcomeRpc)
                .checkBeforeContinue(
                  { sessionID: id },
                  {
                    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(42_000)]),
                    location: input.session.location,
                    headers: { "x-opencode-session": id },
                  },
                )
                .catch(() => undefined)

              const current = available() && server.client === client

              const next = dispatch({
                type: "checked",
                attempt,
                result: !current ? "cancelled" : checked?.ready === true ? "ready" : "blocked",
                blockingFile: checked?.blockingFile,
              })

              if (next.kind !== "sending" || next.attempt !== attempt) {
                finishFocus()

                return
              }

              const accepted = await client.session
                .prompt(
                  {
                    sessionID: id,
                    id: next.requestID,
                    text: [
                      ctx.t("interruption.prompt"),
                      ...(checked?.resolvedByUser ? [ctx.t("interruption.acceptedSave")] : []),
                      ...(checked?.resolvedCopyByUser ? [ctx.t("interruption.acceptedCopy")] : []),
                    ].join(" "),
                    metadata: {
                      displayText: ctx.t("interruption.promptLabel"),
                      comments: [],
                      attachments: [],
                    },
                  },
                  { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]) },
                )
                .then(
                  () => true,
                  () => false,
                )

              dispatch({ type: "sent", attempt, ok: accepted })
              finishFocus()
            }

            return (
              <section
                ref={card}
                tabIndex={-1}
                aria-label={ctx.t("interruption.title")}
                class={`flex flex-col gap-2 rounded-lg border border-v2-border-border-muted bg-v2-state-bg-danger p-4 text-13-regular text-v2-text-text-base ${actionCardFocusClass}`}
              >
                <div role="status" class="flex flex-col gap-2">
                  <h2 class="flex items-center gap-2 text-14-medium text-v2-state-fg-danger">
                    <Icon name="outline-hexagonal-warning" size="small" />
                    {ctx.t("interruption.title")}
                  </h2>
                  <p>{ctx.t("interruption.restart")}</p>
                  <Show when={interruption()?.marker.interruption?.lastKnown}>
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
                  <Show when={lastStep()}>{(step) => <p>{ctx.t("interruption.lastStep", { step: step() })}</p>}</Show>
                  <Show when={contentsToCheck()}>
                    {(contents) => (
                      <p>{ctx.t(contents() === "save" ? "interruption.checkSave" : "interruption.checkCopy")}</p>
                    )}
                  </Show>
                  <Show when={visibleError()}>
                    {(error) => (
                      <p>{ctx.t(error() === "check" ? "interruption.checkFailed" : "interruption.sendFailed")}</p>
                    )}
                  </Show>
                </div>
                <Show when={canContinue()}>
                  <div>
                    <Button
                      type="button"
                      variant="submit"
                      data-primary-action
                      disabled={!available() || !view().enabled}
                      onClick={() => void resume()}
                    >
                      {ctx.t(view().checking ? "interruption.checking" : "interruption.continue")}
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

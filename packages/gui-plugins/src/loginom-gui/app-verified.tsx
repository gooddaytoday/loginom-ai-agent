import { createLatest, usePlugin, type Plugin } from "@opencode/plugin/gui"
import { TurnResultRenderer, type TurnResultProps } from "@opencode/plugin/gui/builtin"
import { AppVerifiedRpc, Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Schema } from "effect"
import { createMemo, createSignal, For, Show } from "solid-js"
import type definition from "./index"
import { loginomStepPhrase } from "./step-phrase"

const decodeReport = Schema.decodeUnknownSync(Report)

const verificationLink = "max-w-full cursor-pointer break-words text-left align-top text-v2-text-text-accent underline-offset-2 hover:underline"

function AppVerified(input: TurnResultProps) {
  const ctx = usePlugin<typeof definition>()

  const request = createMemo(
    () => {
      const hasLoginomStep = input.messages.some((message) =>
        message.content.some((part) => part.type === "tool" && part.name.startsWith("loginom_dock_")),
      )

      if (!hasLoginomStep) return

      const session = input.session
      const location = session.location

      if (!location) return

      return { client: session.server.client, location, sessionID: session.id }
    },
    undefined,
    {
      equals: (left, right) =>
        left?.client === right?.client &&
        left?.location.directory === right?.location.directory &&
        left?.location.workspaceID === right?.location.workspaceID &&
        left?.sessionID === right?.sessionID,
    },
  )

  return (
    <Show when={request()} keyed>
      {({ client, location, sessionID }) => {
        const [attempt, setAttempt] = createSignal(0)

        const summary = createLatest(attempt, async (_attempt, signal) =>
          decodeReport(
            await client.rpc(AppVerifiedRpc).summary(
              { sessionID, promptID: input.promptID },
              { location, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) },
            ),
          ),
        )

        const hasFacts = () => Boolean(summary.latest?.facts.length)

        const gaps = createMemo(
          () => summary.latest?.notVerified.filter((gap) => hasFacts() || gap.status === "unconfirmed") ?? [],
        )

        return (
          <>
            <Show when={summary.error !== undefined}>
              <div role="status" class="mt-6 mb-3 flex flex-wrap items-center gap-2 text-14-regular">
                <span>{ctx.t("verified.loadFailed")}</span>
                <Button type="button" size="small" variant="outline" onClick={() => setAttempt((value) => value + 1)}>
                  {ctx.t("verified.retry")}
                </Button>
              </div>
            </Show>
            <Show when={summary.latest && (hasFacts() || gaps().length) ? summary.latest : undefined}>
              {(report) => (
                <section
                  aria-label={ctx.t(hasFacts() ? "verified.title" : "verified.unchecked")}
                  class="mt-6 mb-3 w-full min-w-0 rounded-lg border border-v2-border-border-base px-3 py-2.5"
                >
                  <Show when={report().facts.length > 0}>
                    <h3 class="flex items-center gap-1.5 text-14-medium text-v2-state-fg-success">
                      <Icon name="circle-check" size="small" />
                      {ctx.t("verified.title")}
                    </h3>
                    <ul class="my-2 list-disc space-y-1 pl-5 text-14-regular">
                      <For each={report().facts}>
                        {(fact) => (
                          <li>
                            <button
                              type="button"
                              class={verificationLink}
                              onClick={() => input.revealTool(fact.source.toolCallID)}
                            >
                              {loginomStepPhrase(ctx, fact.evidence)}
                            </button>
                            <Show when={fact.relativeToSave}>
                              {(save) => (
                                <>
                                  {" · "}
                                  <button
                                    type="button"
                                    class={verificationLink}
                                    onClick={() => input.revealTool(save().source.toolCallID)}
                                  >
                                    {ctx.t(`verified.saveTiming.${save().timing}`)}
                                  </button>
                                </>
                              )}
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                  <Show when={gaps().length > 0}>
                    <p class="text-13-regular text-v2-text-text-muted">
                      <strong>{ctx.t("verified.unchecked")}</strong>
                      <For each={gaps()}>
                        {(gap) => {
                          const subject = ctx.t(`verified.reason.${gap.reason}`)

                          const label =
                            gap.reason === "unreadTableRows" ? subject : ctx.t(`verified.gap.${gap.status}`, { subject })

                          return (
                            <>
                              {" · "}
                              <Show when={gap.call} fallback={label}>
                                {(call) => (
                                  <button
                                    type="button"
                                    class={verificationLink}
                                    onClick={() => input.revealTool(call().toolCallID)}
                                  >
                                    {label}
                                  </button>
                                )}
                              </Show>
                            </>
                          )
                        }}
                      </For>
                    </p>
                  </Show>
                </section>
              )}
            </Show>
          </>
        )
      }}
    </Show>
  )
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(TurnResultRenderer, { render: AppVerified })
}

export default setup

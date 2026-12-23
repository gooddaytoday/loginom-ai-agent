import { usePlugin, type Plugin } from "@opencode/plugin/gui"
import { TurnResultRenderer, type TurnResultProps } from "@opencode/plugin/gui/builtin"
import { AppVerifiedRpc, Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Schema } from "effect"
import { createMemo, For, Show } from "solid-js"
import { turnStopped, verificationVerdict } from "./app-verified-machine"
import { createAppVerification } from "./app-verified-request"
import type definition from "./index"
import { loginomStepPhrase } from "./step-phrase"

const decodeReport = Schema.decodeUnknownSync(Report)

const verificationLink =
  "max-w-full cursor-pointer break-words text-left align-top underline-offset-2 hover:underline"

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
        const verification = createAppVerification(async (signal) =>
          decodeReport(
            await client.rpc(AppVerifiedRpc).summary({ sessionID, promptID: input.promptID }, { location, signal }),
          ),
        )

        const report = () => verification.view().report

        const hasFacts = () => Boolean(report()?.facts.length)

        const gaps = createMemo(
          () => report()?.notVerified.filter((gap) => hasFacts() || gap.status === "unconfirmed") ?? [],
        )

        const verdict = createMemo(() => {
          const value = report()

          if (!value) return

          return verificationVerdict(
            value,
            turnStopped(input.messages, input.session.server.data.session.message.list(sessionID), input.promptID),
          )
        })

        // The same limit applies to many reads: name it once with their number; each click shows the next one.
        const limits = createMemo(() => {
          const groups = new Map<string, NonNullable<ReturnType<typeof gaps>[number]["call"]>[]>()

          for (const gap of gaps()) {
            const subject = ctx.t(`verified.reason.${gap.reason}`)
            // A run without a receipt beside confirmed ones must not read as the opposite of «Запуск завершён».
            const someRuns =
              gap.reason === "noExecutionReceipt" && report()?.facts.some((fact) => fact.evidence.kind === "executed")
            const label =
              gap.reason === "unreadTableRows"
                ? subject
                : someRuns
                  ? ctx.t("verified.gap.someRuns")
                  : ctx.t(`verified.gap.${gap.status}`, { subject })
            const calls = groups.get(label) ?? []

            if (gap.call) calls.push(gap.call)
            groups.set(label, calls)
          }

          return [...groups].map(([label, calls]) => ({ label, calls }))
        })

        return (
          <>
            <Show when={verification.view().failed}>
              <div role="status" class="mt-6 mb-3 flex flex-wrap items-center gap-2 text-14-regular">
                <span>{ctx.t("verified.loadFailed")}</span>
                <Button type="button" size="small" variant="outline" onClick={verification.retry}>
                  {ctx.t("verified.retry")}
                </Button>
              </div>
            </Show>
            <Show when={verdict()} keyed>
              {(verdict) => (
                <section
                  aria-label={ctx.t(hasFacts() ? "verified.title" : "verified.unchecked")}
                  class="mt-3 mb-3 w-full min-w-0 text-13-regular text-v2-text-text-muted"
                >
                  <details class="group">
                    <summary class="flex w-fit max-w-full cursor-pointer list-none items-center gap-1 break-words [&::-webkit-details-marker]:hidden">
                      <Icon name="outline-chevron-right" size="small" class="shrink-0 group-open:rotate-90" />
                      {ctx.t(`verified.summary.${verdict}`)}
                    </summary>
                    <Show when={report()!.facts.length > 0}>
                      <ul class="my-2 list-disc space-y-1 pl-5 text-14-regular">
                        <For each={report()!.facts}>
                          {(fact) => (
                            <li>
                              <button
                                type="button"
                                class={verificationLink}
                                onClick={() => input.revealTool(fact.source)}
                              >
                                {fact.saveConfirmedLater
                                  ? ctx.t("verified.saveConfirmedLater")
                                  : // The file counts every workflow, the reopened screen only one: no second node count.
                                    fact.evidence.kind === "savedFileRead"
                                    ? ctx.t("verified.savedFileReadLine")
                                    : loginomStepPhrase(ctx, fact.evidence, {
                                        savePathConfirmed: fact.savePathConfirmed,
                                      })}
                              </button>
                              <Show when={fact.relativeToSave}>
                                {(save) => (
                                  <>
                                    {" · "}
                                    <button
                                      type="button"
                                      class={verificationLink}
                                      onClick={() => input.revealTool(save().source)}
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
                      <p>
                        <strong>{ctx.t("verified.unchecked")}</strong>
                        <For each={limits()}>
                          {(limit) => {
                            let next = 0

                            return (
                              <>
                                {" · "}
                                <Show when={limit.calls.length > 0} fallback={limit.label}>
                                  <button
                                    type="button"
                                    class={verificationLink}
                                    onClick={() => input.revealTool(limit.calls[next++ % limit.calls.length]!)}
                                  >
                                    {limit.label}
                                    {limit.calls.length > 1 ? ` (${limit.calls.length})` : ""}
                                  </button>
                                </Show>
                              </>
                            )
                          }}
                        </For>
                      </p>
                    </Show>
                  </details>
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

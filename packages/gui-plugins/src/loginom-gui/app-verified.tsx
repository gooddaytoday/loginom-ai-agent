import { usePlugin, type Plugin } from "@opencode/plugin/gui"
import { TurnResultRenderer, type TurnResultProps } from "@opencode/plugin/gui/builtin"
import { AppVerifiedRpc, Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Schema } from "effect"
import { createMemo, For, Show } from "solid-js"
import { turnStopped, verificationList, verificationVerdict } from "./app-verified-machine"
import { createAppVerification } from "./app-verified-request"
import type definition from "./index"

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

        const list = createMemo(() => {
          const value = report()

          return value ? verificationList(ctx, ctx.locale.locale(), value) : { facts: [], gaps: [] }
        })

        const verdict = createMemo(() => {
          const value = report()

          if (!value) return

          return verificationVerdict(
            value,
            turnStopped(input.messages, input.session.server.data.session.message.list(sessionID), input.promptID),
          )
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
            {/* The new timeline hangs the answer's copy actions 28 px below it: the line starts under them. */}
            <Show when={verdict()} keyed>
              {(verdict) => (
                <section
                  aria-label={ctx.t(hasFacts() ? "verified.title" : "verified.unchecked")}
                  class="mt-3 mb-3 w-full min-w-0 text-13-regular text-v2-text-text-muted [[data-timeline=next]_&]:mt-7"
                >
                  <details class="group">
                    <summary class="flex w-fit max-w-full cursor-pointer list-none items-center gap-1 break-words [&::-webkit-details-marker]:hidden">
                      <Icon name="outline-chevron-right" size="small" class="shrink-0 group-open:rotate-90" />
                      {ctx.t(`verified.summary.${verdict}`)}
                    </summary>
                    <Show when={list().facts.length > 0}>
                      <ul class="my-2 list-disc space-y-1 pl-5 text-14-regular">
                        <For each={list().facts}>
                          {(line) => {
                            // Each click on a merged line shows its next step.
                            let next = 0
                            let timed = 0

                            return (
                              <li>
                                <button
                                  type="button"
                                  class={verificationLink}
                                  onClick={() => input.revealTool(line.sources[next++ % line.sources.length]!)}
                                >
                                  {line.text}
                                </button>
                                <Show when={line.timing}>
                                  {(timing) => (
                                    <>
                                      {" · "}
                                      <button
                                        type="button"
                                        class={verificationLink}
                                        onClick={() =>
                                          input.revealTool(line.timingSources[timed++ % line.timingSources.length]!)
                                        }
                                      >
                                        {ctx.t(`verified.saveTiming.${timing()}`)}
                                      </button>
                                    </>
                                  )}
                                </Show>
                                {line.sources.length > 1 ? ` · ${line.sources.length}` : ""}
                              </li>
                            )
                          }}
                        </For>
                      </ul>
                    </Show>
                    <Show when={list().gaps.length > 0}>
                      <p>
                        <strong>{ctx.t("verified.unchecked")}</strong>
                        <For each={list().gaps}>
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

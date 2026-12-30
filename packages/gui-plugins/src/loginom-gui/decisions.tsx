import { usePlugin, type Plugin } from "@opencode/plugin/gui"
import { TurnResultRenderer, type TurnResultProps } from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { createMemo, For, Show } from "solid-js"
import type definition from "./index"
import { turnDecisions } from "./turn-decisions"

type Decisions = NonNullable<ReturnType<typeof turnDecisions>>

const stack = "flex flex-col gap-1.5"

function TurnDecisions(props: TurnResultProps) {
  const ctx = usePlugin<typeof definition>()
  const decisions = createMemo(() => turnDecisions(props.messages))

  const total = (item: Decisions["changes"][number]) => ctx.t("decisions.change", item)

  return (
    <Show when={decisions()}>
      {(found) => (
        // Under the new timeline's copy actions, as the verified line; that line then has nothing left to clear.
        <section
          aria-label={ctx.t("decisions.title")}
          class="mt-3 mb-3 flex w-full min-w-0 flex-col gap-3 text-13-regular leading-5 text-v2-text-text-base wrap-anywhere [[data-timeline=next]_&]:mt-7 [[data-timeline=next]_&+section]:mt-3"
        >
          <Show when={found().changes.length > 0 || found().conclusion}>
            <div class={stack}>
              <Lines lines={found().changes.map(total)} />
              <Show when={found().conclusion}>{(text) => <p>{text()}</p>}</Show>
            </div>
          </Show>
          <Show when={found().lines.length > 0}>
            <div class={stack}>
              <h3 class="font-[600]">{ctx.t("decisions.title")}</h3>
              <Lines lines={found().lines} />
            </div>
          </Show>
          <Show when={found().question}>
            {(question) => (
              // The answer is an ordinary message, so the question leads to the message field.
              <button
                type="button"
                class="w-fit max-w-full cursor-pointer text-start font-[600] underline-offset-2 hover:underline"
                onClick={() => ctx.screen.current()?.composer.focus()}
              >
                {question()}
              </button>
            )}
          </Show>
          <Show when={found().rest}>
            {(rest) => (
              <details class="group">
                <summary class="flex w-fit max-w-full cursor-pointer list-none items-center gap-1 text-v2-text-text-muted [&::-webkit-details-marker]:hidden">
                  <Icon name="outline-chevron-right" size="small" class="shrink-0 group-open:rotate-90" />
                  {ctx.t(`decisions.rest.${rest().label}`, { count: rest().changes.length + rest().lines.length })}
                </summary>
                <div class="mt-1.5">
                  <Lines lines={[...rest().changes.map(total), ...rest().lines]} />
                </div>
              </details>
            )}
          </Show>
        </section>
      )}
    </Show>
  )
}

function Lines(props: { lines: string[] }) {
  return (
    <Show when={props.lines.length > 0}>
      <ul class={stack}>
        <For each={props.lines}>{(line) => <li>{line}</li>}</For>
      </ul>
    </Show>
  )
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(TurnResultRenderer, { render: TurnDecisions })
}

export default setup

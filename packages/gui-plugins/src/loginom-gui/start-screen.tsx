import type { Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, type NewSessionSlotInput } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { For, Match, Show, Switch } from "solid-js"
import type definition from "./index"
import { recentRows, startCase } from "./start-model"

const exampleOrigin = "loginom-gui.example"

const sampleName = "sales-demo.csv"

export const registerStartScreen: Plugin.Setup<typeof definition> = (ctx) => {
  const startExample = async (input: NewSessionSlotInput) => {
    // The sample is not part of the startup bundle.
    const sample = await import("./sales-demo.csv?raw")

    input.start(ctx.t("startSamplePrompt"), exampleOrigin, new File([sample.default], sampleName, { type: "text/csv" }))
  }

  const Question = () => (
    <h1 class="text-center text-[28px] font-[600] leading-8 text-v2-text-text-base @max-xl:text-[22px]">
      {ctx.t("startHeading")}
    </h1>
  )

  ctx.add(BuiltinSlot, {
    at: "session.new.heading",
    // The task comes first: the window and the dock already carry the product's name and mark.
    render: (input) => (
      <Switch>
        <Match when={startCase(input.conversations()) === "day"}>
          <Question />
        </Match>
        <Match when={startCase(input.conversations()) === "first"}>
          <h1 class="text-[24px] font-normal leading-8 text-v2-text-text-base @max-xl:text-[19px] @max-xl:leading-7">
            {ctx.t("startFirst")}
            <strong class="font-semibold">{ctx.t("startFirstDo")}</strong>
            {ctx.t("startFirstDrop")}
          </h1>
          <div class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button variant="contrast" onClick={() => void startExample(input)}>
              {ctx.t("startSample")}
            </Button>
            <span class="text-[13px] text-v2-text-text-muted">{ctx.t("startSampleFile", { name: sampleName })}</span>
          </div>
        </Match>
      </Switch>
    ),
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.composer.placeholder",
    render: (input) => (
      <>{ctx.t(startCase(input.conversations()) === "first" ? "startPlaceholderFirst" : "startPlaceholder")}</>
    ),
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.composer.project",
    render: (input) => (
      <>
        <span class="sr-only">{ctx.t("startProject", { name: input.project })}</span>
        <Icon name="folder" size="small" class="shrink-0" />
        <span class="truncate" aria-hidden="true">
          {input.project}
        </span>
        <Icon name="chevron-down" size="small" class="shrink-0" />
      </>
    ),
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.below",
    render(input) {
      const rows = () => recentRows(input.conversations() ?? [], Date.now())

      const line = (row: ReturnType<typeof rows>[number]) => {
        if (row.waits) return ctx.t("startWaiting")

        if (row.when === "yesterday") return ctx.t("startYesterday")

        if (row.when === "today")
          return ctx.t("startToday", {
            time: new Intl.DateTimeFormat(ctx.locale.locale(), { hour: "numeric", minute: "2-digit" }).format(
              row.updated,
            ),
          })

        return new Intl.DateTimeFormat(ctx.locale.locale(), { day: "numeric", month: "long" }).format(row.updated)
      }

      return (
        <Show when={startCase(input.conversations()) === "day"}>
          <section aria-label={ctx.t("startContinue")} class="mt-3">
            <h2 class="text-[15px]! font-normal! text-v2-text-text-muted!">{ctx.t("startContinue")}</h2>
            <ul class="mt-1">
              <For each={rows().map((row) => row.id)}>
                {(id) => {
                  const row = () => rows().find((item) => item.id === id)

                  return (
                    <Show when={row()}>
                      {(row) => (
                        <li class="border-t border-v2-border-border-base">
                          <button
                            type="button"
                            data-slot="start-conversation"
                            class="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 rounded-sm py-2 text-start hover:bg-v2-overlay-simple-overlay-hover"
                            onClick={() => input.openSession(id)}
                          >
                            <strong class="truncate text-[16px] leading-6 font-semibold text-v2-text-text-base">
                              {row().title}
                            </strong>
                            <Show when={row().waits}>
                              <span class="col-start-2 row-span-2 row-start-1 font-semibold text-v2-text-text-accent">
                                {ctx.t("startAnswer")}
                              </span>
                            </Show>
                            <span class="col-start-1 truncate text-[14px] leading-5 text-v2-text-text-muted">
                              {line(row())}
                            </span>
                          </button>
                        </li>
                      )}
                    </Show>
                  )
                }}
              </For>
            </ul>
          </section>
        </Show>
      )
    },
  })
}

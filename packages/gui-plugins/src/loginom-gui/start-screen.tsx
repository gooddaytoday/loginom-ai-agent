import type { Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, ComposerAddItem } from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { For, Show, createSignal, onCleanup } from "solid-js"
import type definition from "./index"
import { recentRows, startCase } from "./start-model"
import salesDemo from "./sales-demo.csv?raw"

const exampleOrigin = "loginom-gui.example"
const salesDemoDownload = "data:text/csv;charset=utf-8," + encodeURIComponent(salesDemo)

const examples = [
  {
    title: "startAbc",
    detail: "startAbcDetail",
    prompt: "startAbcPrompt",
    icon: "bullet-list",
    color: "--v2-text-text-accent",
  },
  {
    title: "startDocument",
    detail: "startDocumentDetail",
    prompt: "startDocumentPrompt",
    icon: "file-document",
    color: "--v2-state-fg-success",
  },
  {
    title: "startScenario",
    detail: "startScenarioDetail",
    prompt: "startScenarioPrompt",
    icon: "branch",
    color: "--v2-state-fg-info",
  },
  {
    title: "startQuality",
    detail: "startQualityDetail",
    prompt: "startQualityPrompt",
    icon: "check",
    color: "--v2-agent-writer-solid",
  },
  {
    title: "startBuildTogether",
    detail: "startBuildTogetherDetail",
    prompt: "startBuildTogetherPrompt",
    icon: "branch",
    color: "--v2-state-fg-info",
  },
] as const

export const registerStartScreen: Plugin.Setup<typeof definition> = (ctx) => {
  const progress = ctx.stores.startExamples
  const visible = () => !progress.value.dismissed && progress.value.ownSessions < 3

  ctx.add(BuiltinSlot, {
    at: "session.new.heading",
    // The task comes first: the window and the dock already carry the product's name and mark.
    render: () => (
      <h1 class="text-center text-[28px] font-[600] leading-8 text-v2-text-text-base @max-xl:text-[22px]">
        {ctx.t("startHeading")}
      </h1>
    ),
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.composer.placeholder",
    render: () => <>{ctx.t("startPlaceholder")}</>,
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

  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("startExamples")
    },
    when: (input) => input.isNewSession && !visible(),
    run: () => progress.set({ dismissed: false, ownSessions: 0 }),
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.below",
    render(input) {
      const [showSalesDemo, setShowSalesDemo] = input.draftState(exampleOrigin, () => createSignal(false))
      onCleanup(
        input.onStarted((origin) => {
          if (origin === exampleOrigin) return
          progress.update((draft) => {
            draft.ownSessions = Math.min(3, draft.ownSessions + 1)
          })
        }),
      )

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
        <>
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
          <Show when={startCase(input.conversations()) === "first" && visible()}>
            <section aria-label={ctx.t("startExamples")} class="mt-2">
              <div class="mb-2 flex items-center justify-between">
                <h2 class="text-sm! font-semibold! text-v2-text-text-muted!">{ctx.t("startExamples")}</h2>
                <IconButton
                  icon={<Icon name="close" />}
                  variant="ghost-muted"
                  aria-label={ctx.t("startDismiss")}
                  onClick={() =>
                    progress.update((draft) => {
                      draft.dismissed = true
                    })
                  }
                />
              </div>
              <Show when={showSalesDemo()}>
                <a class="mb-2 inline-flex text-sm underline" href={salesDemoDownload} download="sales-demo.csv">
                  sales-demo.csv
                </a>
              </Show>
              <div class="grid grid-cols-1 gap-2 @min-xl:grid-cols-2">
                <For each={examples}>
                  {(example) => (
                    <button
                      type="button"
                      data-slot="start-example"
                      classList={{ "@min-xl:col-span-2": example.title === "startBuildTogether" }}
                      class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 rounded-[10px] border border-v2-border-border-base px-3 py-2.5 text-start hover:bg-v2-overlay-simple-overlay-hover"
                      onClick={() => {
                        const buildsTogether = example.title === "startBuildTogether"

                        if (buildsTogether && showSalesDemo() && input.hasPromptText()) return
                        input.insertPrompt(ctx.t(example.prompt), exampleOrigin)
                        setShowSalesDemo(buildsTogether)
                      }}
                    >
                      <span
                        class="row-span-2 grid size-8 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--example-accent)_13%,transparent)] text-[color:var(--example-accent)]"
                        style={{ "--example-accent": `var(${example.color})` }}
                      >
                        <Icon name={example.icon} />
                      </span>
                      <strong class="text-[15px] leading-5 font-semibold text-v2-text-text-base">
                        {ctx.t(example.title)}
                      </strong>
                      <span class="text-[13px] leading-5 text-v2-text-text-muted">{ctx.t(example.detail)}</span>
                    </button>
                  )}
                </For>
              </div>
            </section>
          </Show>
        </>
      )
    },
  })
}

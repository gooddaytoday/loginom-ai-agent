import { fileSummaryRpc, type FileSummary } from "@loginom-ai-agent/loginom-agent/file-summary"
import { isRepeatSkill } from "@loginom-ai-agent/product"
import type { Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, type NewSessionSlotInput } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { For, Match, Show, Switch, createResource, onCleanup } from "solid-js"
import { useRepeats } from "./catalog-profile"
import type definition from "./index"
import { fileActions, recentRows, startCase, tableFile } from "./start-model"

const exampleOrigin = "loginom-gui.example"

const sampleName = "sales-demo.csv"

const rowClass =
  "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 rounded-sm py-2 text-start hover:bg-v2-overlay-simple-overlay-hover"

const rowTitle = "truncate text-[16px] leading-6 font-semibold text-v2-text-text-base"

const rowLine = "col-start-1 truncate text-[14px] leading-5 text-v2-text-text-muted"

/** The calculation this draft repeats, when it was opened by «Повторить». */
function repeated(input: NewSessionSlotInput) {
  const skill = input.skill()

  return skill && isRepeatSkill(skill.id) ? skill : undefined
}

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

  const First = (props: { input: NewSessionSlotInput }) => (
    <>
      <h1 class="text-[24px] font-normal leading-8 text-v2-text-text-base @max-xl:text-[19px] @max-xl:leading-7">
        {ctx.t("startFirst")}
        <strong class="font-semibold">{ctx.t("startFirstDo")}</strong>
        {ctx.t("startFirstDrop")}
      </h1>
      <div class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="contrast" onClick={() => void startExample(props.input)}>
          {ctx.t("startSample")}
        </Button>
        <span class="text-[13px] text-v2-text-text-muted">{ctx.t("startSampleFile", { name: sampleName })}</span>
      </div>
    </>
  )

  const actions = {
    revenue: ["startRevenue", "startRevenuePrompt"],
    months: ["startMonths", "startMonthsPrompt"],
    forecast: ["startForecast", "startForecastPrompt"],
    totals: ["startTotals", "startTotalsPrompt"],
    errors: ["startErrors", "startErrorsPrompt"],
  } as const

  // Calendar days, so the time zone of the window never moves them.
  const period = (value: { from: string; to: string }) =>
    new Intl.DateTimeFormat(ctx.locale.locale(), {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).formatRange(new Date(value.from), new Date(value.to))

  const FileCard = (props: {
    input: NewSessionSlotInput
    name: string
    summary: Extract<FileSummary, { status: "table" }>
  }) => (
    <>
      <h1 class="text-[26px] font-[600] leading-8 text-v2-text-text-base @max-xl:text-[20px] @max-xl:leading-6">
        {ctx.t("startFile")}
      </h1>
      <section
        data-slot="start-file"
        aria-label={props.name}
        class="mt-3 rounded-[10px] border border-t-4 border-v2-border-border-base border-t-v2-text-text-accent px-4 py-3"
      >
        <h2 class="truncate text-[17px]! font-semibold! leading-6 text-v2-text-text-base!">{props.name}</h2>
        <dl class="mt-1 flex flex-wrap gap-x-6 gap-y-1">
          <For
            each={[
              ...(props.summary.rows === undefined
                ? []
                : [["startFileRows", new Intl.NumberFormat(ctx.locale.locale()).format(props.summary.rows)] as const]),
              ["startFileColumns", String(props.summary.columns.length)] as const,
              ...(props.summary.period ? [["startFilePeriod", period(props.summary.period)] as const] : []),
            ]}
          >
            {([label, value]) => (
              <div class="flex flex-col">
                <dt class="text-[13px] leading-5 text-v2-text-text-muted">{ctx.t(label)}</dt>
                <dd class="text-[18px] leading-6 text-v2-text-text-base">{value}</dd>
              </div>
            )}
          </For>
        </dl>
        <div class="mt-3 flex flex-wrap gap-2">
          <Show
            when={repeated(props.input)}
            fallback={
              <For each={fileActions(props.summary.columns)}>
                {(action, index) => (
                  <Button
                    variant={index() === 0 ? "contrast" : "neutral"}
                    onClick={() => props.input.start(ctx.t(actions[action][1]), exampleOrigin)}
                  >
                    {ctx.t(actions[action][0])}
                  </Button>
                )}
              </For>
            }
          >
            {(skill) => (
              <Button variant="contrast" onClick={() => props.input.send()}>
                {ctx.t("rerun.run", { name: skill().name })}
              </Button>
            )}
          </Show>
        </div>
      </section>
    </>
  )

  // The analyser reads the file on the server, so the window stays free; a file it cannot read gets no card.
  const Heading = (props: { input: NewSessionSlotInput }) => {
    const file = () => tableFile(props.input.files())
    const lifetime = new AbortController()

    onCleanup(() => lifetime.abort())

    const [summary] = createResource(
      () => file()?.path,
      (path) =>
        ctx.servers
          .get(props.input.server)
          ?.client.rpc(fileSummaryRpc)
          .read(
            { path },
            {
              location: { directory: props.input.directory },
              signal: AbortSignal.any([lifetime.signal, ctx.signal, AbortSignal.timeout(20_000)]),
            },
          )
          .catch(() => undefined),
    )

    // Guarded reads: the draft page must not suspend while the file is read.
    const table = () => {
      if (summary.state !== "ready") return

      return summary.latest?.status === "table" ? summary.latest : undefined
    }

    const card = () => {
      const current = file()
      const found = table()

      if (current && found) return { name: current.filename, summary: found }
    }

    return (
      <Show
        when={card()}
        keyed
        fallback={
          <Switch>
            <Match when={repeated(props.input)}>
              {(skill) => (
                <>
                  <h1 class="text-center text-[28px] font-[600] leading-8 text-v2-text-text-base @max-xl:text-[22px]">
                    {ctx.t("rerun.heading", { name: skill().name })}
                  </h1>
                  <p class="mt-2 text-center text-[15px] text-v2-text-text-muted">{ctx.t("rerun.drop")}</p>
                </>
              )}
            </Match>
            <Match when={file() || startCase(props.input.conversations()) === "day"}>
              <Question />
              <Show when={summary.loading}>
                <p class="mt-2 text-center text-[13px] text-v2-text-text-muted" role="status">
                  {ctx.t("startFileReading")}
                </p>
              </Show>
            </Match>
            <Match when={startCase(props.input.conversations()) === "first"}>
              <First input={props.input} />
            </Match>
          </Switch>
        }
      >
        {(found) => <FileCard input={props.input} name={found.name} summary={found.summary} />}
      </Show>
    )
  }

  ctx.add(BuiltinSlot, {
    at: "session.new.heading",
    // The task comes first: the window and the dock already carry the product's name and mark.
    render: (input) => <Heading input={input} />,
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.composer.placeholder",
    render: (input) => (
      <>
        {ctx.t(
          tableFile(input.files())
            ? "startPlaceholderFile"
            : startCase(input.conversations()) === "first"
              ? "startPlaceholderFirst"
              : "startPlaceholder",
        )}
      </>
    ),
  })

  ctx.add(BuiltinSlot, {
    at: "session.new.composer.project",
    render: (input) => (
      <>
        <span class="sr-only">
          {input.project ? ctx.t("startProject", { name: input.project }) : ctx.t("startNoProject")}
        </span>
        <Icon name="folder" size="small" class="shrink-0" />
        <span class="truncate" aria-hidden="true">
          {input.project ?? ctx.t("startNoProject")}
        </span>
        <Icon name="chevron-down" size="small" class="shrink-0" />
      </>
    ),
  })

  const Continue = (props: { input: NewSessionSlotInput }) => {
    const repeats = useRepeats()
    const rows = () => recentRows(props.input.conversations() ?? [], Date.now())

    const line = (row: ReturnType<typeof rows>[number]) => {
      if (row.waits) return ctx.t("startWaiting")

      if (row.works) return ctx.t("startWorking")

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
      <Show
        when={
          startCase(props.input.conversations()) === "day" &&
          !tableFile(props.input.files()) &&
          !repeated(props.input)
        }
      >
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
                          class={rowClass}
                          onClick={() => props.input.openSession(id)}
                        >
                          <strong class={rowTitle}>{row().title}</strong>
                          <Show when={row().waits}>
                            <span class="col-start-2 row-span-2 row-start-1 font-semibold text-v2-text-text-accent">
                              {ctx.t("startAnswer")}
                            </span>
                          </Show>
                          <span class={rowLine}>{line(row())}</span>
                        </button>
                      </li>
                    )}
                  </Show>
                )
              }}
            </For>
            <For each={repeats().slice(0, 2)}>
              {(repeat) => (
                <li class="border-t border-v2-border-border-base">
                  <button type="button" data-slot="start-repeat" class={rowClass} onClick={repeat.start}>
                    <strong class={rowTitle}>{repeat.name}</strong>
                    <span class="col-start-2 row-span-2 row-start-1 font-semibold text-v2-text-text-base">
                      {ctx.t("rerun.use")}
                    </span>
                    <span class={rowLine}>{ctx.t("rerun.row")}</span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
    )
  }

  ctx.add(BuiltinSlot, {
    at: "session.new.below",
    render: (input) => <Continue input={input} />,
  })
}

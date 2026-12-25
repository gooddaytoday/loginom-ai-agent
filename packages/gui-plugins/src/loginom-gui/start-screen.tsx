import { fileSummaryRpc } from "@loginom-ai-agent/loginom-agent/file-summary"
import { isRepeatSkill } from "@loginom-ai-agent/product"
import type { Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, type NewSessionSlotInput } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { For, Match, Show, Switch, createMemo, createResource, onCleanup } from "solid-js"
import { useRepeats } from "./catalog-profile"
import { dashboardSkills } from "./contract"
import type definition from "./index"
import type { MessageRequests } from "./message-request"
import { describedFiles, fileActions, isTable, recentRows, startCase } from "./start-model"

const isUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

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

export function registerStartScreen(ctx: Parameters<Plugin.Setup<typeof definition>>[0], requests: MessageRequests) {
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
    months: ["startMonths", "startMonthsPrompt"],
    forecast: ["startForecast", "startForecastPrompt"],
    totals: ["startTotals", "startTotalsPrompt"],
    dashboard: ["startDashboard", "startDashboardPrompt"],
    errors: ["startErrors", "startErrorsPrompt"],
  } as const

  const start = (input: NewSessionSlotInput, action: keyof typeof actions) => {
    const [shown, text] = actions[action]
    if (action !== "dashboard") return input.start(ctx.t(text), exampleOrigin)
    // Its skill goes along; the message field adds the file.
    requests.send({ server: input.server, skills: dashboardSkills, text: ctx.t(text), shown: ctx.t(shown) })
  }

  // Calendar days, so the time zone of the window never moves them.
  const period = (value: { from: string; to: string }) =>
    new Intl.DateTimeFormat(ctx.locale.locale(), {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).formatRange(new Date(value.from), new Date(value.to))

  /** One attached file. Alone it has the room for its facts and for what can be done with it; among others, one line. */
  const FileFacts = (props: { input: NewSessionSlotInput; name: string; path?: string; alone: boolean }) => {
    const lifetime = new AbortController()

    onCleanup(() => lifetime.abort())

    // The analyser reads the file on the server, so the window stays free.
    const [summary] = createResource(
      () => isTable(props.name) && props.path,
      (path) => {
        const client = ctx.servers.get(props.input.server)?.client
        const signal = AbortSignal.any([lifetime.signal, ctx.signal, AbortSignal.timeout(20_000)])
        if (!client) return

        // The folder of a new conversation may still be starting on the server.
        return retry(
          () =>
            client.rpc(fileSummaryRpc).read({ path }, { location: { directory: props.input.directory }, signal }),
          { attempts: 25, delay: 100, maxDelay: 1_000, retryIf: (error) => !signal.aborted && isUnavailable(error) },
        ).catch(() => undefined)
      },
    )
    // Guarded reads: the draft page must not suspend while the file is read.
    const table = () => {
      if (summary.state !== "ready") return

      return summary.latest?.status === "table" ? summary.latest : undefined
    }
    const facts = () => {
      const found = table()

      return (
        found && [
          ...(found.rows === undefined
            ? []
            : [["startFileRows", new Intl.NumberFormat(ctx.locale.locale()).format(found.rows)] as const]),
          ["startFileColumns", String(found.columns.length)] as const,
          ...(found.period ? [["startFilePeriod", period(found.period)] as const] : []),
        ]
      )
    }
    // Every file gets a word: without one it looks as if it had not been added.
    const note = () => {
      if (!isTable(props.name)) return ctx.t("startFileOther")

      return ctx.t(summary.loading ? "startFileReading" : "startFileUnread")
    }

    return (
      <li
        class="min-w-0"
        classList={{
          "py-2": props.alone,
          "flex flex-wrap items-baseline justify-between gap-x-4 border-t border-v2-border-border-base py-1 first:border-t-0": !props.alone,
        }}
      >
        <h2
          class="min-w-0 max-w-full truncate leading-6 font-[600]! text-v2-text-text-base!"
          classList={{ "text-[17px]!": props.alone, "text-[15px]!": !props.alone }}
        >
          {props.name}
        </h2>
        <Show
          when={facts()}
          fallback={
            <p class="text-[13px] leading-5 text-v2-text-text-muted" role="status">
              {note()}
            </p>
          }
        >
          {(items) => (
            <Show
              when={props.alone}
              fallback={
                <p class="text-[13px] leading-5 text-v2-text-text-muted">
                  {items()
                    .map(([label, value]) => `${ctx.t(label)}: ${value}`)
                    .join(" · ")}
                </p>
              }
            >
              <dl class="mt-1 flex flex-wrap gap-x-6 gap-y-1">
                <For each={items()}>
                  {([label, value]) => (
                    <div class="flex flex-col">
                      <dt class="text-[13px] leading-5 text-v2-text-text-muted">{ctx.t(label)}</dt>
                      <dd class="text-[18px] leading-6 text-v2-text-text-base">{value}</dd>
                    </div>
                  )}
                </For>
              </dl>
            </Show>
          )}
        </Show>
        {/* For several files a ready task would not say which one it means. */}
        <Show when={props.alone && !repeated(props.input) && table()}>
          {(found) => (
            <div class="mt-3 flex flex-wrap gap-2">
              <For each={fileActions(found().columns)}>
                {(action, index) => (
                  <Button
                    variant={index() === 0 ? "contrast" : "neutral"}
                    onClick={() => start(props.input, action)}
                  >
                    {ctx.t(actions[action][0])}
                  </Button>
                )}
              </For>
            </div>
          )}
        </Show>
      </li>
    )
  }

  const FilesCard = (props: { input: NewSessionSlotInput }) => {
    // Keyed by id: the list is rebuilt on every change, and a row must not read its file again.
    const files = createMemo(() => new Map(describedFiles(props.input.files()).map((file) => [file.id, file])))
    const heading = () => ctx.t(files().size === 1 ? "startFile" : "startFiles")

    return (
      <>
        <h1 class="text-[26px] font-[600] leading-8 text-v2-text-text-base @max-xl:text-[20px] @max-xl:leading-6">
          {heading()}
        </h1>
        <section
          data-slot="start-file"
          aria-label={heading()}
          class="mt-3 rounded-[10px] border border-t-4 border-v2-border-border-base border-t-v2-text-text-accent px-4 py-1"
        >
          <ul class="max-h-[32vh] overflow-y-auto">
            <For each={[...files().keys()]}>
              {(id) => (
                <FileFacts
                  input={props.input}
                  path={files().get(id)?.path}
                  name={files().get(id)?.filename ?? ""}
                  alone={files().size === 1}
                />
              )}
            </For>
          </ul>
          <Show when={repeated(props.input)}>
            {(skill) => (
              <Button class="mt-1 mb-2" variant="contrast" onClick={() => props.input.send()}>
                {ctx.t("rerun.run", { name: skill().name })}
              </Button>
            )}
          </Show>
        </section>
      </>
    )
  }

  const Heading = (props: { input: NewSessionSlotInput }) => (
    <Show
      when={describedFiles(props.input.files()).length}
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
          <Match when={startCase(props.input.conversations()) === "day"}>
            <Question />
          </Match>
          <Match when={startCase(props.input.conversations()) === "first"}>
            <First input={props.input} />
          </Match>
        </Switch>
      }
    >
      <FilesCard input={props.input} />
    </Show>
  )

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
          describedFiles(input.files()).length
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
          !describedFiles(props.input.files()).length &&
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

import { usePlugin } from "@opencode/plugin/gui"
import { createMemo, For, Match, Show, Switch, type JSX } from "solid-js"
import type { dict } from "./i18n/en"
import type definition from "./index"
import type { VariablesSnapshot, VariablesState } from "./machine"

type Usage = VariablesSnapshot["usages"][number]

type NodeAction = (usage: Usage) => (() => void) | undefined

type VariableLabel = keyof typeof dict

const columns = ["variables.name", "variables.type", "variables.value", "variables.usedIn"] as const

const row = "grid gap-x-4 gap-y-1 px-2 py-2 @min-[36rem]:grid-cols-[1fr_0.8fr_1fr_1.6fr]"

const section = "@container mt-4 border-t border-border-weak-base pt-3"

export function PackageVariablesUnread() {
  const ctx = usePlugin<typeof definition>()

  return (
    <section class={section} aria-label={ctx.t("variables.title")}>
      <h3 class="text-14-medium">{ctx.t("variables.title")}</h3>
      <p class="mt-1 text-13-regular text-text-weak">{ctx.t("variables.unread")}</p>
    </section>
  )
}

export function PackageVariables(props: {
  state: VariablesState
  toggle: (open: boolean) => void
  retry: () => void
  nodeAction: NodeAction
}) {
  const ctx = usePlugin<typeof definition>()
  const ready = () => props.state.kind === "ready" ? props.state.snapshot : undefined

  return (
    <details
      class={section}
      open={props.state.kind !== "closed"}
      onToggle={(event) => props.toggle(event.currentTarget.open)}
    >
      <summary class="cursor-pointer text-14-medium">{ctx.t("variables.title")}</summary>
      <Show when={props.state.kind !== "closed"}>
        <div class="mt-3 flex min-w-0 flex-col gap-2 text-13-regular">
          <Switch>
            <Match when={props.state.kind === "loading"}>
              <p role="status" class="text-text-weak">
                {ctx.t("variables.loading")}
              </p>
            </Match>
            <Match when={props.state.kind === "unavailable"}>
              <p role="alert" class="text-text-weak">{ctx.t("variables.unavailable")}</p>
              <ctx.ui.Button class="w-fit" onClick={props.retry}>{ctx.t("packages.retry")}</ctx.ui.Button>
            </Match>
            <Match when={ready()}>
              {(snapshot) => <VariablesTable snapshot={snapshot()} nodeAction={props.nodeAction} />}
            </Match>
          </Switch>
        </div>
      </Show>
    </details>
  )
}

function VariablesTable(props: { snapshot: VariablesSnapshot; nodeAction: NodeAction }) {
  const ctx = usePlugin<typeof definition>()

  const typeLabels = new Map<string, VariableLabel>([
    ["dtBoolean", "variables.type.boolean"],
    ["dtDateTime", "variables.type.dateTime"],
    ["dtFloat", "variables.type.real"],
    ["dtInteger", "variables.type.integer"],
    ["dtString", "variables.type.string"],
    ["dtVariant", "variables.type.variant"],
  ])

  const parameterLabels = new Map<string, VariableLabel>([
    ["FileName", "variables.parameter.fileName"],
    ["TableName", "variables.parameter.tableName"],
  ])

  const localized = (labels: ReadonlyMap<string, VariableLabel>, raw: string) => {
    const key = labels.get(raw)

    return key ? ctx.t(key) : raw
  }

  const defaults = createMemo(() => new Map(props.snapshot.defaults?.map(({ name, value }) => [name, value])))

  const usages = createMemo(() => {
    const byName = new Map<string, Usage[]>()

    for (const usage of props.snapshot.usages) {
      if (usage.scope !== "package") continue
      const entries = byName.get(usage.name)

      if (entries) entries.push(usage)
      else byName.set(usage.name, [usage])
    }

    return byName
  })

  const isPartial = () =>
    props.snapshot.truncated ||
    props.snapshot.definitionsCoverage !== "complete" ||
    props.snapshot.defaultsCoverage !== "complete" ||
    props.snapshot.usagesCoverage === "partial"

  function Cell(cell: { label: (typeof columns)[number]; children: JSX.Element }) {
    return (
      <div role="cell" class="grid min-w-0 grid-cols-[min(8.5rem,42%)_minmax(0,1fr)] gap-2 @min-[36rem]:block">
        <span class="text-text-weak @min-[36rem]:hidden" aria-hidden="true">
          {ctx.t(cell.label)}
        </span>
        <div class="[overflow-wrap:anywhere]">{cell.children}</div>
      </div>
    )
  }

  return (
    <>
      <p class="text-text-weak">
        {ctx.t(props.snapshot.source === "saved" ? "variables.saved" : "variables.window")}
        <Show when={isPartial()}> · {ctx.t("variables.partial")}</Show>
      </p>
      <Show when={props.snapshot.definitions === null}>
        <p class="text-text-weak">{ctx.t("variables.unavailable")}</p>
      </Show>
      <Show when={props.snapshot.definitions?.length === 0 && props.snapshot.definitionsCoverage === "complete"}>
        <p>{ctx.t("variables.empty")}</p>
      </Show>
      <Show when={props.snapshot.definitions?.length}>
        <div role="table" aria-label={ctx.t("variables.title")} class="rounded-lg border border-border-weak-base">
          <div role="row" class={`${row} text-text-weak @max-[36rem]:sr-only`}>
            <For each={columns}>{(key) => <div role="columnheader">{ctx.t(key)}</div>}</For>
          </div>
          <For each={props.snapshot.definitions}>
            {(entry) => (
              <div role="row" class={`${row} border-t border-border-weak-base first:border-t-0`}>
                <Cell label="variables.name">
                  <strong>{entry.name}</strong>
                </Cell>
                <Cell label="variables.type">{localized(typeLabels, entry.type)}</Cell>
                <Cell label="variables.value">
                  {defaults().get(entry.name) === ""
                    ? ctx.t("variables.emptyValue")
                    : (defaults().get(entry.name) ?? "—")}
                </Cell>
                <Cell label="variables.usedIn">
                  <For each={usages().get(entry.name)} fallback="—">
                    {(usage) => {
                      const label = () => `${usage.nodeLabel || usage.nodeId} · ${localized(parameterLabels, usage.parameter)}`

                      return (
                        <div>
                          <Show when={props.nodeAction(usage)} fallback={label()} keyed>
                            {(action) => (
                              <button type="button" class="cursor-pointer text-start underline" onClick={action}>
                                {label()}
                              </button>
                            )}
                          </Show>
                        </div>
                      )
                    }}
                  </For>
                </Cell>
              </div>
            )}
          </For>
        </div>
      </Show>
    </>
  )
}

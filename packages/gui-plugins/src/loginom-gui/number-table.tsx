import { createKeyed, Panel, useDrawer, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot } from "@opencode/plugin/gui/builtin"
import { Option } from "effect"
import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import en from "./i18n/en"
import { dashboardSkills } from "./contract"
import type definition from "./index"
import type { MessageRequests } from "./message-request"
import { decodeOutputSample, type OutputRows } from "./node-output"
import { requestSample, type SampleState } from "./node-output/machine"
import { cellText, dashboardSource, inputRows, nodeFacts, rowName, turnTable, type Cell, type NumberTable } from "./number-facts"
import { componentName, componentKey } from "./package-schema/graph"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import { rowFlow, settings, storedNode } from "./package-schema/settings"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

type Selection = { found: NumberTable; value: string; column: string; row: string }

const panelID = "number"

export function registerNumberTable(ctx: Context, schema: PackageSchemaNavigation, requests: MessageRequests) {
  const panelKey = `${ctx.id}:${panelID}`
  const [selections, setSelections] = createSignal(new Map<string, Selection>())
  const tab = {
    id: panelID,
    closable: "hover" as const,
    get title() {
      return ctx.t("number.title")
    },
  }

  const origin = (session: MountedSession, selection: Selection, close?: () => void) => (
    <Origin ctx={ctx} schema={schema} session={session} selection={selection} close={close} />
  )

  const select = (session: MountedSession, selection: Selection) => {
    setSelections(new Map(selections()).set(session.key, selection))

    // A narrow window has no room beside the chat.
    if (!ctx.layout.narrow()) return ctx.layout.open(panelKey, session)

    const dialog = ctx.dialogs.open(() => (
      <ctx.ui.Dialog title={ctx.t("number.title")}>{origin(session, selection, () => dialog.close())}</ctx.ui.Dialog>
    ))
  }

  ctx.add(Panel, {
    id: panelID,
    region: "side",
    width: 440,
    list: (input) => (input.open.includes(panelID) && selections().has(input.session.key) ? [tab] : []),
    render(props) {
      const drawer = useDrawer()

      // Keyed by the table, so another of its numbers keeps the facts already read.
      return (
        <Show when={selections().get(props.session.key)?.found.partID} keyed>
          {(_part) => (
            <div class="h-full min-h-0 w-full min-w-0 overflow-auto p-4" data-scrollable={drawer ? "" : undefined}>
              <Origin ctx={ctx} schema={schema} session={props.session} selection={selections().get(props.session.key)!} />
            </div>
          )}
        </Show>
      )
    },
  })

  const buildDashboard = (session: MountedSession, found: NumberTable) =>
    requests.send({
      server: session.server.id,
      session: session.id,
      skills: dashboardSkills,
      // Labels repeat, so the agent gets the node itself; the person sees only the short line.
      text: ctx.t("number.dashboardPrompt", {
        node: JSON.stringify({ label: found.node.label, guid: found.node.guid, port: found.port }),
      }),
      shown: ctx.t("number.dashboard"),
    })

  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    order: -1,
    render(input) {
      const found = createMemo(() => {
        const session = input.session

        if (input.busy || !session.server.connected) return
        const data = session.server.data.session

        if (data.status(session.id) !== "idle" || data.get(session.id)?.parentID) return

        return turnTable(data.message.list(session.id), data.get(session.id)?.revert?.messageID)
      })

      // The number lives in memory, and a new turn can change its node. A tab without one (also a stored one after a
      // restart) is closed, so the side panel shows another tab or closes.
      createKeyed(
        () => {
          const session = input.session
          const held = selections().has(session.key)

          if (held && !input.busy) return
          const stored = ctx.layout.stored(session).includes(panelID)

          if (held || stored) return { session, held, stored }
        },
        ({ session, held, stored }) => {
          if (held) {
            const next = new Map(selections())
            next.delete(session.key)
            setSelections(next)
          }

          if (stored) ctx.layout.close(panelKey, session)
        },
      )

      return (
        <Show when={input.active && input.session.visit} keyed>
          {(_visit) => (
            <Show when={found()?.partID} keyed>
              {(_part) => (
                <Show when={found()}>
                  {(table) => (
                    <ResultTable
                      ctx={ctx}
                      session={input.session}
                      found={table()}
                      pick={(selection) => select(input.session, selection)}
                      dashboard={() => {
                        const data = input.session.server.data.session
                        const id = input.session.id
                        const source = dashboardSource(data.message.list(id), data.get(id)?.revert?.messageID)
                        return source && (() => buildDashboard(input.session, source))
                      }}
                    />
                  )}
                </Show>
              )}
            </Show>
          )}
        </Show>
      )
    },
  })
}

/** Closed until asked for: the answer usually has the model's own table. */
function ResultTable(props: {
  ctx: Context
  session: MountedSession
  found: NumberTable
  pick: (selection: Selection) => void
  /** Sends the request for a dashboard of this table; undefined when there is none to offer. */
  dashboard: () => VoidFunction | undefined
}) {
  const ctx = props.ctx
  const [open, setOpen] = createSignal(false)
  const [sample, setSample] = createSignal<SampleState>({ kind: "historical" })
  const [hint, setHint] = createSignal(false)
  const target = () => Math.min(100, props.found.rowCount)
  let cancel: VoidFunction | undefined
  onCleanup(() => cancel?.())

  const rows = () => {
    const state = sample()
    const historical = props.found.rows

    return (state.kind === "fresh" && state.rows.length >= historical.length ? state.rows : historical).slice(0, target())
  }

  const load = async (signal: AbortSignal) => {
    const location = props.session.location

    if (!location) return
    const reply = await props.session.server.client.rpc.call(
      {
        rpcID: "loginom.node-output",
        method: "sample",
        location,
        input: {
          sessionID: props.session.id,
          messageID: props.found.messageID,
          toolCallID: props.found.partID,
          port: props.found.port,
        },
      },
      { signal },
    )

    return Option.getOrUndefined(decodeOutputSample(reply.output))
  }

  const toggle = () => {
    setOpen(!open())

    if (!open()) return

    // The hint is for one viewing only.
    const store = ctx.stores["loginom.number.hint"]

    if (store.value && !store.value.seen) {
      setHint(true)
      store.update((draft) => {
        draft.seen = true
      })
    }

    if (rows().length < target() && sample().kind !== "loading") cancel = requestSample({ load, update: setSample })
  }

  const locale = () => ctx.locale.locale()

  const pick = (row: readonly Cell[], index: number, column: number) => {
    setHint(false)
    props.pick({
      found: props.found,
      value: cellText(row[column]!, locale(), true).text,
      column: props.found.columns[column] ?? "",
      row: rowName(row, locale()) ?? ctx.t("number.row", { number: index + 1 }),
    })
  }

  return (
    <div class="my-2 flex min-w-0 flex-col items-start gap-1.5 text-13-regular">
      <div class="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <button
          type="button"
          class="min-w-0 rounded text-start text-v2-text-text-muted wrap-anywhere hover:text-v2-text-text-base"
          aria-expanded={open()}
          onClick={toggle}
        >
          <span aria-hidden="true">{open() ? "▾ " : "▸ "}</span>
          {ctx.t("number.line", { node: props.found.node.label })} · {ctx.plural("output.rows", props.found.rowCount)}
        </button>
        <Show when={props.dashboard()}>
          {(build) => (
            <ctx.ui.Button variant="neutral" size="small" onClick={() => build()()}>
              {ctx.t("number.dashboard")}
            </ctx.ui.Button>
          )}
        </Show>
      </div>
      <Show when={open()}>
        <Show when={rows().length}>
          <Show when={hint()}>
            <p role="status" class="text-v2-text-text-muted">
              {ctx.t("number.hint")}
            </p>
          </Show>
          <Rows
            label={props.found.node.label}
            columns={props.found.columns}
            rows={rows()}
            locale={locale()}
            pick={pick}
          />
        </Show>
        <p role="status" class="text-v2-text-text-muted">
          <Show when={sample().kind !== "loading"} fallback={ctx.t("number.loading")}>
            <Show when={rows().length < props.found.rowCount}>
              <Show when={rows().length}>
                {ctx.t("number.shown", { shown: rows().length, total: props.found.rowCount })}{" "}
              </Show>
              <Show when={rows().length < target()}>{ctx.t(rows().length ? "number.restUnavailable" : "number.unavailable")}</Show>
            </Show>
          </Show>
        </p>
      </Show>
    </div>
  )
}

function Rows(props: {
  label: string
  columns: readonly string[]
  rows: OutputRows
  locale: string
  pick?: (row: readonly Cell[], index: number, column: number) => void
}) {
  return (
    <div
      class="max-h-80 w-full min-w-0 overflow-auto rounded-md border border-v2-border-border-base"
      role="region"
      aria-label={props.label}
      tabindex={0}
      data-scrollable
    >
      <table class="w-max min-w-full border-separate border-spacing-0 whitespace-nowrap text-13-regular tabular-nums">
        <thead class="sticky top-0 bg-v2-background-bg-base">
          <tr>
            <For each={props.columns}>
              {(column) => (
                <th scope="col" class="px-2.5 py-1.5 text-start text-v2-text-text-muted">
                  {column}
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {(row, index) => (
              <tr>
                <For each={row}>
                  {(cell, column) => {
                    const shown = () => cellText(cell, props.locale)

                    return (
                      <td class="border-t border-v2-border-border-base px-2.5 py-1.5">
                        <Show when={props.pick && shown().number} fallback={shown().text}>
                          <button
                            type="button"
                            class="-mx-1 cursor-pointer rounded px-1 tabular-nums underline decoration-v2-border-border-base decoration-dotted underline-offset-4 hover:bg-v2-action-control-neutral-action-hover"
                            onClick={() => props.pick?.(row, index(), column())}
                          >
                            {shown().text}
                          </button>
                        </Show>
                      </td>
                    )
                  }}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  )
}

/** The panel: the number, its node and what enters it. A fact that is not known is left out. */
function Origin(props: {
  ctx: Context
  schema: PackageSchemaNavigation
  session: MountedSession
  selection: Selection
  close?: () => void
}) {
  const ctx = props.ctx
  const found = props.selection.found
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  const [diagram] = createResource(async () => {
    const session = props.session
    const data = session.server.data.session

    // Never read the window while the agent works in it.
    if (data.status(session.id) !== "idle") return
    const request = { sessionID: session.id, serverID: session.server.id, directory: session.directory }

    // A closed package only means fewer facts.
    const live = await props.schema.readSchema(request, lifetime.signal).catch(() => undefined)

    return live?.snapshot ?? undefined
  })

  const facts = () => {
    const snapshot = diagram.state === "ready" ? diagram.latest : undefined

    return snapshot && nodeFacts(snapshot, found.node.guid)
  }

  // The same read a node picked on the diagram makes: once per saved version, never during a turn.
  const [stored] = createResource(
    () => {
      const snapshot = diagram.state === "ready" ? diagram.latest : undefined

      if (snapshot?.source !== "window" || !facts()) return
      const { document_id, workflow_id } = snapshot.workflow

      return { document_id, workflow_id }
    },
    async (target) => {
      const session = props.session
      const data = session.server.data.session

      if (data.status(session.id) !== "idle") return
      const request = { sessionID: session.id, serverID: session.server.id, directory: session.directory }
      const steps = data
        .message.list(session.id)
        .flatMap((message) => (message.type === "assistant" ? message.content : []))
        .filter(
          (part) =>
            part.type === "tool" &&
            part.name.startsWith("loginom_") &&
            (part.state.status === "completed" || part.state.status === "error"),
        ).length

      return props.schema.readStoredSettings(request, target, steps).catch(() => undefined)
    },
  )

  const saved = () => (stored.state === "ready" ? stored.latest : undefined)

  const kind = () => facts()?.node ?? { guid: found.node.guid, label: "", type: found.node.type, position: null, ports: [] }

  const does = () => {
    const key = `does.${componentKey(kind())}`

    return Object.hasOwn(en, key) ? ctx.t(key as keyof typeof en) : undefined
  }

  const configured = () => {
    const node = facts()?.node

    return node ? settings(storedNode(node, saved()?.snapshot), ctx.t, ctx.locale.locale()) : []
  }

  const inputs = () => {
    const session = props.session
    const data = session.server.data.session

    return (facts()?.inputs ?? []).flatMap((input) => {
      const table = inputRows(data.message.list(session.id), input, data.get(session.id)?.revert?.messageID)

      return table ? [{ label: input.label, ...table }] : []
    })
  }

  const flow = () => {
    const current = facts()
    const format = new Intl.NumberFormat(ctx.locale.locale())
    const list = (counts: readonly number[]) => counts.map((count) => format.format(count)).join(" + ")
    const input = current && rowFlow(current.graph, current.node).input

    return input
      ? ctx.t("rows.flow", { input: list(input), output: list([found.rowCount]) })
      : ctx.t("rows.output", { output: list([found.rowCount]) })
  }

  return (
    <div class="flex min-w-0 flex-col gap-3 text-13-regular wrap-anywhere">
      <div>
        <p class="text-20-medium tabular-nums">{props.selection.value}</p>
        <p class="text-v2-text-text-muted">
          {props.selection.column} · {props.selection.row}
        </p>
      </div>
      <div>
        <p class="text-v2-text-text-muted">{ctx.t("node")}</p>
        <h3 class="text-14-medium">{found.node.label}</h3>
        <Show when={componentKey(kind())}>
          <p class="text-v2-text-text-muted">{ctx.t(componentName(kind()))}</p>
        </Show>
        <Show when={does()}>{(text) => <p>{text()}</p>}</Show>
        <p>{flow()}</p>
      </div>
      <Show when={stored.loading}>
        <p role="status" class="text-v2-text-text-muted">
          {ctx.t("settingsReading")}
        </p>
      </Show>
      <Show when={saved()?.unsaved && !configured().length}>
        <p class="text-v2-text-text-muted">{ctx.t("settingsAfterSave")}</p>
      </Show>
      <Show when={configured().length}>
        <dl class="grid gap-1.5">
          <For each={configured()}>
            {(setting) => (
              <div>
                <dt class="text-v2-text-text-muted">{setting.label}</dt>
                <dd>{setting.value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
      <For each={inputs()}>
        {(input) => (
          <div class="grid min-w-0 gap-1">
            <p class="text-v2-text-text-muted">
              {input.label ? ctx.t("number.inputFrom", { node: input.label }) : ctx.t("number.input")}
              {" · "}
              {ctx.plural("output.rows", input.rowCount)}
            </p>
            <Rows
              label={input.label ?? ctx.t("number.input")}
              columns={input.columns}
              rows={input.rows}
              locale={ctx.locale.locale()}
            />
          </div>
        )}
      </For>
      <Show when={facts()}>
        <ctx.ui.Button
          variant="neutral"
          class="self-start"
          onClick={() => {
            props.close?.()
            props.schema.openNode(props.session, found.node.guid)
          }}
        >
          {ctx.t("showOnSchema")}
        </ctx.ui.Button>
      </Show>
    </div>
  )
}

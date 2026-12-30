import { createKeyed, useDrawer, usePlugin, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { useI18n } from "@opencode/ui/context/i18n"
import { Icon } from "@opencode/ui/icon"
import { Tooltip } from "@opencode/ui/tooltip"
import { createMemo, createSignal, For, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js"
import { collapsedNodes, holderOf, linkKey } from "../collapsed-nodes"
import { schemaNodeChanges, workflowAt } from "../compare-schemas"
import { PackageChangesCard } from "../package-changes"
import type { ReplacementRequests } from "../package-changes-replacements"
import { nodeRows, shownChanges } from "../package-changes-data"
import { FactsTable } from "../package-changes-rows"
import type { PackageChangeActions } from "../package-changes-model"
import type { PackageViewConnection } from "../package-view"
import type { PackageSelection } from "../contract"
import type { PackageCopy } from "../copy"
import { importSourceLabel, uploadName } from "../import-source-label"
import { guid, type Graph, type Node, type Port, type Snapshot } from "./contract"
import {
  buildDiagram,
  cardHeight,
  cardWidth,
  componentKey,
  arrange,
  componentName,
  fitColumns,
  fitScale,
  linkLabelAnchor,
  nativePortKey,
  smallestScale,
  type Diagram,
  type LinkLabelAnchor,
} from "./graph"
import { emptyDiagramText, markOf, nodeMarks, savedPackage, type NodeMarks } from "./marks"
import { rowFlow, settings, storedNode } from "./settings"
import type definition from "../index"
import { locateSavedNode, type Event, type LoadResult, type SessionRequest, type SessionTarget, type State } from "./machine"
import { createSchemaModel, readStoredSchema } from "./model"

type Translate = Parameters<Plugin.Setup<typeof definition>>[0]["t"]

type Ready = Extract<State, { status: "ready" }>

function nodeLabel(node: Node, translate: Translate) {
  if (node.boundary_role === "input") return translate("submodelInput")

  if (node.boundary_role === "output") return translate("submodelOutput")

  // A block without a title of its own is stored under its engine class: an import is then called by its file.
  if (node.label && node.label !== node.type) return uploadName(node.label)
  const file = importSourceLabel(node.text_import?.file_or_url)?.split(/[\\/]/).at(-1)

  return file || componentLabel(node, translate)
}

function componentLabel(node: Node, translate: Translate) {
  return translate(componentName(node))
}

function portLabel(node: Node, port: Port, translate: Translate) {
  const key = nativePortKey(node, port)

  if (port.name && !/^(Input|Output)_Data(Tree)?-\d+$/.test(port.name)) return port.name

  return key ? translate(key) : translate("port", { number: port.index + 1 })
}

// Components whose purpose one short sentence says for everyone; the rest are named by Loginom's own title.
const purposes = [
  "importtextfile",
  "importexcelfile",
  "dbimport",
  "exporttextfile",
  "exportexcelfile",
  "calcdata",
  "joindata",
  "uniondata",
  "groupdata",
  "filterdata",
  "sorting",
  "reformcolumns",
] as const

function rowText(graph: Pick<Graph, "links">, node: Node, translate: Translate, format: Intl.NumberFormat) {
  const flow = rowFlow(graph, node)
  const list = (counts: readonly number[]) => counts.map((count) => format.format(count)).join(" + ")

  if (flow.input && flow.output) return translate("rows.flow", { input: list(flow.input), output: list(flow.output) })

  if (flow.output) return translate("rows.output", { output: list(flow.output) })

  if (flow.input) return translate("rows.input", { input: list(flow.input) })
}

function NodeDetails(props: {
  diagram: Diagram
  index: number
  t: Translate
  rows?: string
  compact?: boolean
  stored?: StoredSettings
  locale: string
}) {
  const entry = () => props.diagram.nodes.find((item) => "index" in item && item.index === props.index)

  const shown = (node: Node) => storedNode(node, props.stored?.snapshot)

  return (
    <Show when={entry()} keyed>
      {(current) => (
        <>
          <Show when={!props.compact}>
            <p class="loginom-schema-muted">{props.t("node")}</p>
          </Show>
          <h3>{nodeLabel(current.node, props.t)}</h3>
          <p class="loginom-schema-muted">{componentLabel(current.node, props.t)}</p>
          <Show when={purposes.find((key) => key === componentKey(current.node))}>
            {(key) => <p>{props.t(`does.${key()}`)}</p>}
          </Show>
          <Show when={props.rows}>{(rows) => <p>{rows()}</p>}</Show>
          <Show when={props.stored?.reading}>
            <p class="loginom-schema-muted" role="status">
              {props.t("settingsReading")}
            </p>
          </Show>
          <Show when={props.stored?.unsaved && !current.node.boundary_role && !settings(current.node, props.t, props.locale).length}>
            <p class="loginom-schema-muted">{props.t("settingsAfterSave")}</p>
          </Show>
          <dl class="loginom-schema-facts">
            <For each={settings(shown(current.node), props.t, props.locale)}>
              {(setting) => (
                <div>
                  <dt>{setting.label}</dt>
                  <dd>{setting.value}</dd>
                </div>
              )}
            </For>
            <For each={[...current.inputs, ...current.outputs]}>
              {(item) => {
                const output = item.port.direction === "output"

                const connected = props.diagram.links.flatMap((link) => {
                  const here = output ? link.source : link.target
                  const there = output ? link.target : link.source

                  return here.port === item ? [`«${nodeLabel(there.entry.node, props.t)}»`] : []
                })

                return (
                  <div>
                    <dt>
                      {props.t(item.port.direction)} «{portLabel(current.node, item.port, props.t)}»
                    </dt>
                    <dd>
                      {connected.length
                        ? `${output ? "→" : "←"} ${connected.join(", ")}`
                        : props.t("schemaDisconnected")}
                    </dd>
                  </div>
                )
              }}
            </For>
          </dl>
        </>
      )}
    </Show>
  )
}

function PackagePath(props: { value?: PackageCopy; t: Translate; copy?: () => void }) {
  const path = () => props.value === "workspaceUnavailable" ? null : props.value

  return (
    <div class="loginom-schema-section loginom-schema-title">
      <Show
        when={path()}
        fallback={
          <span class="loginom-schema-muted">
            {props.t(props.value === "workspaceUnavailable" ? "target.workspaceUnavailable" : "copy.pathUnavailable")}
          </span>
        }
      >
        {(value) => (
          <span class="min-w-0">
            <Show when={value().lastSave}>
              <span class="loginom-schema-muted block">{props.t("copy.lastSave")}</span>
            </Show>
            <code>{value().path}</code>
          </span>
        )}
      </Show>
      <Button
        type="button"
        size="small"
        variant="ghost"
        disabled={!path()}
        onClick={props.copy}
      >
        <Icon name="copy" size="small" />
        {props.t("copy.path")}
      </Button>
    </div>
  )
}

function LinkCount(props: {
  anchor?: LinkLabelAnchor
  endpoints: string
  number: string
  description: string
  time: string
}) {
  const [tapped, setTapped] = createSignal(false)
  const compact = () => props.anchor?.compact ?? true

  const tooltip = () => `${props.description} · ${props.time}`

  return (
    <div
      class="loginom-schema-link-count"
      classList={{ "is-inline": !!props.anchor }}
      style={props.anchor && { left: `${props.anchor.x}px`, top: `${props.anchor.y}px` }}
    >
      <Tooltip
        value={tooltip()}
        contentClass="loginom-schema-link-count-tooltip"
        placement={props.anchor?.compact ? "top" : "bottom"}
        gutter={props.anchor?.compact ? cardHeight / 2 - 12 : 4}
        forceOpen={tapped() || undefined}
      >
        <button
          type="button"
          aria-label={props.description}
          classList={{ "is-compact": compact() }}
          style={props.anchor && { width: `${props.anchor.width}px` }}
          onClick={() => setTapped(!tapped())}
          onBlur={() => setTapped(false)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !tapped()) return

            event.preventDefault()
            setTapped(false)
          }}
        >
          {props.anchor ? (compact() ? "…" : props.number) : `${props.endpoints} · …`}
        </button>
      </Tooltip>
    </div>
  )
}

function WorkflowView(props: {
  state: Ready
  dispatch: (event: Event) => void
  t: Translate
  embedded?: boolean
  packageCopy?: PackageCopy
  copyPackage?: () => void
  copyText?: (text: string) => void
  fit?: boolean
  marks?: NodeMarks
  stored?: StoredSettings
}) {
  const i18n = useI18n()
  const numberFormat = createMemo(() => new Intl.NumberFormat(i18n.locale()))

  const timeFormat = createMemo(
    () => new Intl.DateTimeFormat(i18n.locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  )

  let details: HTMLDivElement | undefined
  let viewport: HTMLDivElement | undefined

  const snapshot = () => props.state.snapshot

  const savedSnapshot = () => {
    const current = snapshot()

    if (current.source === "saved") return current
  }

  const path = () => props.state.path
  const workflow = () => path().at(-1)

  const graph = createMemo(() => {
    const current = snapshot()

    return current.source === "window" ? current.workflow : workflow()
  })

  const parent = createMemo(() =>
    path()
      .at(-2)
      ?.nodes.find((node) => node.guid === workflow()?.key.at(-1)),
  )

  const finding = () => {
    const request = props.state.request

    return "sessionID" in request ? request.finding : undefined
  }

  const marked = (node: Node) => !!node.guid && !node.boundary_role && !!finding()?.nodeGuids.includes(node.guid)

  const selection = () => {
    const index = props.state.selected

    return index !== undefined ? graph()?.nodes[index] : undefined
  }

  const selectedSubmodel = () => {
    const node = selection()

    return node && componentKey(node) === "modelgeneric"
  }

  const nested = () => {
    const guid = selection()?.guid

    if (guid) return workflow()?.submodels.find((model) => model.key.at(-1) === guid)
  }

  const packageName = () => snapshot().package.name || props.t("schema")

  const crumbs = () => {
    const current = snapshot()

    return current.source === "window"
      ? current.workflow.navigation_path
      : path()
          .slice(1)
          .map((model) => model.label)
  }

  const comparison = () => props.state.comparison
  const diff = () => comparison()?.changes.schemaDiff
  const showingChanges = () => comparison()?.mode === "after"
  const changes = createMemo(() => comparison()?.changes)

  const rows = createMemo(() => {
    const current = changes()

    return new Map(current ? nodeRows(shownChanges(current), props.t, i18n.locale()).map((row) => [guid(row.guid) ?? row.guid, row]) : [])
  })

  const marks = createMemo(() => {
    const pair = diff()

    return pair ? schemaNodeChanges(pair) : undefined
  })

  const changeMark = (node: Node) => {
    if (!showingChanges() || !node.guid || node.boundary_role) return

    return marks()?.get(node.guid)?.kind ?? (rows().get(node.guid)?.kind === "changed" ? "changed" : undefined)
  }

  const selectedChange = () => {
    const guid = selection()?.guid

    if (showingChanges() && guid) return rows().get(guid)
  }

  const description = (node: Node) => {
    const mark = changeMark(node)

    if (mark) return props.t(`schema.${mark}`)
  }

  const stepDescription = (node: Node) => {
    const mark = stepMark(node)

    if (mark) return props.t(`schema.mark.${mark}`)
  }

  const rowsOf = (node: Node) => {
    const current = graph()

    return current && !node.boundary_role ? rowText(current, node, props.t, numberFormat()) : undefined
  }

  const addedEdges = createMemo(() => {
    const pair = diff()

    return pair ? collapsedNodes(pair).added : undefined
  })

  const currentEdges = createMemo(
    () => new Set(workflowAt(diff()?.after.workflows ?? [], path())?.links.map((link) => linkKey(link))),
  )

  const isAddedEdge = (link: Graph["links"][number]) => {
    const current = workflow()

    return !!current && !!addedEdges()?.has(linkKey(link, holderOf(current)))
  }

  const [overflow, setOverflow] = createSignal(false)
  const [narrow, setNarrow] = createSignal(false)
  const [width, setWidth] = createSignal(0)
  const [enlarged, setEnlarged] = createSignal(false)

  // The panel wraps a diagram that would otherwise shrink past reading; a number keeps resizes from rebuilding it.
  const columns = createMemo(() => {
    const current = graph()

    if (!props.fit || !width() || !current?.nodes.length) return

    if (buildDiagram(current, parent()).width * smallestScale <= width()) return

    return fitColumns(width())
  })

  const diagram = createMemo(() => {
    const current = graph()
    const count = columns()

    if (current?.nodes.length) return buildDiagram(count ? arrange(current, count) : current, parent())
  })

  const fitHeight = () => Math.round(window.innerHeight * 0.6)

  const wholeScale = () => {
    const current = diagram()

    return props.fit && current ? fitScale(current, width()) : 1
  }

  const scale = () => (enlarged() ? 1 : wholeScale())

  const stepMark = (node: Node) =>
    showingChanges()
      ? undefined
      : markOf(node, props.marks ?? new Map(), workflow()?.submodels.find((child) => child.key.at(-1) === node.guid))

  const counts = createMemo(() => {
    const current = diagram()

    // In the shrunk panel the numbers only clutter; the node's details say them.
    if (!current || comparison()?.mode === "before" || (props.fit && scale() < 1)) return []

    const occupied: LinkLabelAnchor[] = []

    return current.links.flatMap((link) => {
      const count = link.link.last_execution_row_count
      const started = link.link.last_execution_started_at

      if (count === undefined || started === undefined || link.source.port.port.kind !== "data" || link.target.port.port.kind !== "data")
        return []

      if (showingChanges() && !currentEdges().has(linkKey(link.link))) return []

      const number = numberFormat().format(count)
      const width = narrow() && number.length > 1 ? undefined : Math.max(24, number.length * 8 + 12)
      const anchor = linkLabelAnchor(current, link, width, occupied)

      if (anchor) occupied.push(anchor)

      const from = nodeLabel(link.source.entry.node, props.t)
      const to = nodeLabel(link.target.entry.node, props.t)

      return [
        {
          anchor,
          endpoints: `${from} → ${to}`,
          number,
          description: props.t("schema.linkRows", { from, to, number }),
          time: props.t("schema.runTime", { time: timeFormat().format(started) }),
        },
      ]
    })
  })

  const fallbackCounts = createMemo(() => counts().filter((count) => !count.anchor))

  return (
    <>
      <Show when={!props.fit || (savedSnapshot()?.workflows.length ?? 0) > 1}>
      <header class="loginom-schema-section loginom-schema-title">
        <Show when={!props.fit}>
          <Icon name="branch" size="large" />
          <div>
            <Show when={!props.embedded}>
              <h2>{packageName()}</h2>
            </Show>
            <p class="loginom-schema-muted">{comparison() ? props.t("changes.copy") : props.t(snapshot().source)}</p>
            <Show when={snapshot().source === "window"}>
              <p class="loginom-schema-muted">{props.t("windowScope")}</p>
            </Show>
          </div>
        </Show>
        <Show when={savedSnapshot()}>
          {(saved) => (
            <Show when={saved().workflows.length > 1}>
              <label class="loginom-schema-module">
                {props.t("module")}
                <select
                  value={String(saved().workflows.indexOf(path()[0]))}
                  onChange={(event) => {
                    const module = saved().workflows[Number(event.currentTarget.value)]

                    if (module) props.dispatch({ type: "module", workflow: module })
                  }}
                >
                  <For each={saved().workflows}>
                    {(module, index) => <option value={index()}>{module.label}</option>}
                  </For>
                </select>
              </label>
            </Show>
          )}
        </Show>
      </header>
      </Show>
      <Show when={props.fit && snapshot().source === "saved"}>
        <p class="loginom-schema-section loginom-schema-muted">{props.t("saved")}</p>
      </Show>
      <Show when={props.state.absent}>
        <p class="loginom-schema-section loginom-schema-muted" role="status">
          {props.t("schema.nodeAbsent")}
        </p>
      </Show>
      <Show when={comparison()}>
        {(change) => (
          <div class="loginom-schema-toggle" role="group" aria-label={props.t("schema.mode")}>
            <Button
              type="button"
              size="small"
              variant={change().mode === "after" ? "outline" : "ghost"}
              aria-pressed={change().mode === "after"}
              onClick={() => props.dispatch({ type: "mode", mode: "after" })}
            >
              {props.t("schema.withChanges")}
            </Button>
            <Button
              type="button"
              size="small"
              variant={change().mode === "before" ? "outline" : "ghost"}
              aria-pressed={change().mode === "before"}
              onClick={() => props.dispatch({ type: "mode", mode: "before" })}
            >
              {props.t("schema.asBefore")}
            </Button>
          </div>
        )}
      </Show>
      <Show when={showingChanges()}>
        <div class="loginom-schema-section loginom-schema-legend">
          <span class="is-added">{props.t("schema.added")}</span>
          <span class="is-changed">{props.t("schema.changed")}</span>
          <span class="is-removed">{props.t("schema.removed")}</span>
          <span class="loginom-schema-link-key is-added">{props.t("schema.linkAdded")}</span>
          <span class="loginom-schema-link-key is-removed">{props.t("schema.linkRemoved")}</span>
        </div>
      </Show>
      <Show when={props.packageCopy !== undefined}>
        <PackagePath value={props.packageCopy} t={props.t} copy={props.copyPackage} />
      </Show>
      {/* A window names its module and scenario even at the top, which says nothing in the panel. */}
      <Show when={crumbs().length > (props.fit && snapshot().source === "window" ? 2 : 0)}>
        <div class="loginom-schema-section loginom-schema-crumbs">
          <span>{[packageName(), ...crumbs()].join(" › ")}</span>
          <Show when={path().length > 1}>
            <Button type="button" variant="neutral" onClick={() => props.dispatch({ type: "leave" })}>
              {props.t("leave")}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={diagram()} keyed fallback={<p class="loginom-schema-section">{props.t("noNodes")}</p>}>
        {(current) => (
          <>
            <Show when={wholeScale() < 1}>
              <div class="loginom-schema-zoom">
                <Button
                  type="button"
                  size="small"
                  variant="ghost"
                  onClick={() => {
                    setEnlarged(!enlarged())
                    queueMicrotask(() =>
                      viewport
                        ?.querySelector('[aria-pressed="true"], .is-error, .is-marked')
                        ?.scrollIntoView({ block: "nearest", inline: "center" }),
                    )
                  }}
                >
                  {props.t(enlarged() ? "schema.whole" : "schema.enlarge")}
                </Button>
              </div>
            </Show>
            <div
              class="loginom-schema-viewport"
              style={props.fit ? { "max-height": `${fitHeight()}px` } : undefined}
              role="region"
              aria-label={props.t(
                comparison() ? (showingChanges() ? "schema.graphAfter" : "schema.graphBefore") : "schema",
              )}
              tabIndex={0}
              ref={(element) => {
                viewport = element

                const observer = new ResizeObserver(() => {
                  setWidth(element.clientWidth)
                  setOverflow(element.scrollWidth > element.clientWidth)
                  setNarrow(element.clientWidth < 400)
                })

                observer.observe(element)
                onCleanup(() => observer.disconnect())
                queueMicrotask(() => {
                  const request = props.state.request
                  const focused = "sessionID" in request && (request.finding || request.targetGuid)

                  if (!element.isConnected) return

                  if (!focused) {
                    // A diagram too large for the panel opens at its failed node, not out of its sight.
                    const failed = props.fit ? element.querySelector(".is-error") : null

                    if (!failed) return
                    const card = failed.getBoundingClientRect()
                    const box = element.getBoundingClientRect()
                    element.scrollTop += card.top - box.top - (box.height - card.height) / 2
                    element.scrollLeft += card.left - box.left - (box.width - card.width) / 2

                    return
                  }

                  const initial = current.nodes.find((node) => "index" in node && node.index === props.state.selected)

                  if (initial && initial.x + cardWidth > element.clientWidth) element.scrollLeft = initial.x - 28

                  if (initial && initial.y + cardHeight > element.clientHeight) element.scrollTop = initial.y - 28
                })
              }}
            >
              <div
                class="loginom-schema-sizer"
                style={
                  scale() < 1
                    ? { width: `${current.width * scale()}px`, height: `${current.height * scale()}px`, overflow: "hidden" }
                    : undefined
                }
              >
              <div
                class="loginom-schema-canvas"
                classList={{ "is-brief": scale() < 1 }}
                style={{
                  width: `${current.width}px`,
                  height: `${current.height}px`,
                  "--loginom-schema-scale": scale(),
                  transform: scale() < 1 ? `scale(${scale()})` : undefined,
                  "transform-origin": "0 0",
                  "margin-inline": scale() < 1 ? "0" : undefined,
                }}
              >
                <svg data-slot="diagram-links" aria-hidden="true" width={current.width} height={current.height}>
                  <For each={current.links}>
                    {(link) => {
                      const from = link.source.port
                      const to = link.target.port
                      const { bend } = link.curve

                      return (
                        <path
                          classList={{
                            "is-added": showingChanges() && isAddedEdge(link.link),
                            "is-removed": showingChanges() && !currentEdges().has(linkKey(link.link)),
                          }}
                          d={`M${from.x} ${from.y}C${from.x + bend} ${from.y} ${to.x - bend} ${to.y} ${to.x} ${to.y}`}
                        />
                      )
                    }}
                  </For>
                </svg>
                <For each={counts().filter((count) => count.anchor)}>{(count) => <LinkCount {...count} />}</For>
                <For each={current.nodes}>
                  {(item) => {
                    const index = "index" in item ? item.index : undefined

                    const model =
                      item.node.guid && workflow()?.submodels.find((child) => child.key.at(-1) === item.node.guid)

                    const title = nodeLabel(item.node, props.t)

                    const content = (
                      <>
                        <Show when={marked(item.node)}>
                          <span class="loginom-schema-mark">{props.t("finding")}</span>
                        </Show>
                        <Show when={stepMark(item.node)}>
                          {(mark) => (
                            <span class={`loginom-schema-mark is-${mark()}`}>{props.t(`schema.mark.${mark()}`)}</span>
                          )}
                        </Show>
                        <Show when={changeMark(item.node)}>
                          {(mark) => (
                            <span class={`loginom-schema-mark is-${mark()}`}>{props.t(`schema.${mark()}`)}</span>
                          )}
                        </Show>
                        <Show when={!rowsOf(item.node)}>
                          <Icon name="branch" />
                        </Show>
                        <strong>{title}</strong>
                        <Show when={!item.node.boundary_role}>
                          <small>
                            {model
                              ? props.t("submodelCount", { number: model.nodes.length })
                              : componentLabel(item.node, props.t)}
                          </small>
                        </Show>
                        <Show when={rowsOf(item.node)}>
                          {(rows) => <small class="loginom-schema-card-rows">{rows()}</small>}
                        </Show>
                        <For each={[...item.inputs, ...item.outputs]}>
                          {(port) => {
                            const connected = current.links.some(
                              (link) => link.source.port === port || link.target.port === port,
                            )

                            return (
                              <span
                                aria-hidden="true"
                                class="loginom-schema-port"
                                classList={{ "is-connected": connected }}
                                title={
                                  portLabel(item.node, port.port, props.t) +
                                  (connected ? "" : ` — ${props.t("schemaDisconnected")}`)
                                }
                                style={{ left: `${port.x - item.x}px`, top: `${port.y - item.y}px` }}
                              />
                            )
                          }}
                        </For>
                      </>
                    )

                    const style = {
                      left: `${item.x}px`,
                      top: `${item.y}px`,
                      width: `${cardWidth}px`,
                      height: `${cardHeight}px`,
                    }

                    return index === undefined ? (
                      <div class="loginom-schema-card" style={style}>
                        {content}
                      </div>
                    ) : (
                      <button
                        type="button"
                        class="loginom-schema-card"
                        classList={{
                          "is-marked": marked(item.node),
                          "is-submodel": componentKey(item.node) === "modelgeneric",
                          "is-added": changeMark(item.node) === "added" || stepMark(item.node) === "added",
                          "is-changed": changeMark(item.node) === "changed" || stepMark(item.node) === "changed",
                          "is-error": stepMark(item.node) === "error",
                          "is-removed": changeMark(item.node) === "removed",
                        }}
                        aria-label={title}
                        title={scale() < 1 ? title : undefined}
                        aria-description={description(item.node) ?? stepDescription(item.node)}
                        aria-pressed={props.state.selected === index}
                        style={style}
                        ref={(element) => {
                          const request = props.state.request

                          if (!("sessionID" in request) || request.node?.node_id !== item.node.guid) return

                          queueMicrotask(() => {
                            if (!element.isConnected || props.state.selected !== index) return
                            element.focus({ preventScroll: true })
                            element.scrollIntoView({ block: "nearest", inline: "nearest" })
                          })
                        }}
                        onClick={() => {
                          props.dispatch({ type: "select", index })
                          queueMicrotask(() => details?.scrollIntoView({ block: "nearest", inline: "nearest" }))
                        }}
                      >
                        {content}
                      </button>
                    )
                  }}
                </For>
              </div>
              </div>
              <Show when={fallbackCounts().length > 0}>
                <div class="loginom-schema-link-count-fallback">
                  <For each={fallbackCounts()}>{(count) => <LinkCount {...count} />}</For>
                </div>
              </Show>
            </div>
            <Show when={!props.fit}>
              <p class="loginom-schema-section loginom-schema-muted">
                {props.t("legend")} {overflow() && props.t("scroll")}
              </p>
            </Show>
          </>
        )}
      </Show>
      <Show when={finding()}>
        {(current) => (
          <p class="loginom-schema-section loginom-schema-finding">
            <strong>{props.t("agentFinding")}</strong> {current().text}
          </p>
        )}
      </Show>
      <div class="loginom-schema-section" classList={{ "is-empty": !!props.fit && !selection() }} ref={details}>
        <Show when={selectedChange()} fallback={
          <Show when={selection() && diagram()} fallback={props.fit ? undefined : props.t("select")}>
            {(current) => (
              <NodeDetails
                diagram={current()}
                index={props.state.selected ?? -1}
                t={props.t}
                rows={(() => {
                  const node = selection()

                  return node && rowsOf(node)
                })()}
                compact={props.fit}
                stored={props.stored}
                locale={i18n.locale()}
              />
            )}
          </Show>
        }>
          {(change) => (
            <>
              <h3>{selection()?.label}</h3>
              <Show when={change().facts.length}>
                <FactsTable facts={change().facts} component={change().component} />
              </Show>
              <Show when={change().settingsUnavailable}>
                <p class="loginom-schema-muted">{props.t("facts.settingsUnavailable")}</p>
              </Show>
              <Show when={change().linkChanges.length}>
                <ul aria-label={props.t("facts.linkChanges")}>
                  <For each={change().linkChanges}>{(entry) => <li>{entry}</li>}</For>
                </ul>
              </Show>
            </>
          )}
        </Show>
        <Show when={props.copyText && selection()}>
          {(node) => (
            <Button type="button" size="small" variant="ghost" onClick={() => {
              const branch = snapshot().source === "window" ? crumbs() : path().map((model) => model.label)
              props.copyText?.([snapshot().package.name, ...branch, nodeLabel(node(), props.t)].filter(Boolean).join(" › "))
            }}>
              <Icon name="copy" size="small" />
              {props.t("copy.node")}
            </Button>
          )}
        </Show>
        <Show when={nested()}>
          {(model) => (
            <Button
              type="button"
              variant="neutral"
              onClick={() => props.dispatch({ type: "enter", workflow: model() })}
            >
              {props.t("enter")}
            </Button>
          )}
        </Show>
        <Show when={snapshot().source === "window" && selectedSubmodel()}>
          <p class="loginom-schema-muted">{props.t("submodelUnavailable")}</p>
        </Show>
      </div>
    </>
  )
}

type DiagramProps = {
  state: Accessor<State>
  dispatch: (event: Event) => void
  t: Translate
  retry: () => void
  embedded?: boolean
  back?: () => void
  packageCopy?: Accessor<PackageCopy | undefined>
  copyPackage?: () => void
  copyText?: (text: string) => void
  comparison?: { session: MountedSession; actions: PackageChangeActions; replacements: ReplacementRequests }
  fit?: boolean
  marks?: NodeMarks
  stored?: StoredSettings
  emptyText?: string
  viewConnection?: PackageViewConnection
}

function SchemaDiagram(props: DiagramProps) {
  const ready = () => {
    const current = props.state()

    if (current.status === "ready") return current
  }

  const missing = () => {
    const current = props.state()

    if (current.status === "missing") return current.reason
  }

  return (
    <section class="loginom-schema-frame">
      <Show when={ready()}>
        {(current) => (
          <WorkflowView
            state={current()}
            dispatch={props.dispatch}
            t={props.t}
            embedded={props.embedded}
            packageCopy={props.packageCopy?.()}
            copyPackage={props.copyPackage}
            copyText={props.copyText}
            fit={props.fit}
            marks={props.marks}
            stored={props.stored}
          />
        )}
      </Show>
      <Show when={props.state().status === "empty" && props.packageCopy?.()}>
        <PackagePath value={props.packageCopy?.()} t={props.t} copy={props.copyPackage} />
      </Show>
      <Show when={!ready()}>
        <div class="loginom-schema-section" role="status">
          <Show when={props.state().status === "loading"}>{props.t("schemaLoading")}</Show>
          <Show when={props.state().status === "empty" || props.state().status === "closed"}>
            {props.emptyText ?? props.t(props.embedded ? "storedSchemaEmpty" : "empty")}
          </Show>
          <Show when={missing()}>
            {(reason) => (props.fit && reason() === "unavailable" ? props.emptyText : props.t(`target.${reason()}`))}
          </Show>
          <Show when={props.state().status === "failed"}>
            <p>{props.t("failed")}</p>
            <Button type="button" variant="neutral" onClick={props.retry}>
              {props.t("schemaRetry")}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={props.back && props.state().status !== "closed"}>
        <footer class="loginom-schema-section" classList={{ "loginom-schema-actions": !!ready()?.comparison }}>
          <Show when={props.comparison}>
            {(comparison) => (
              <Show when={ready()?.comparison?.changes} keyed>
                {(changes) => (
                  <PackageChangesCard
                    changes={changes}
                    session={comparison().session}
                    actions={comparison().actions}
                    replacements={comparison().replacements}
                    connection={props.viewConnection}
                    actionsOnly
                    onSaved={() => props.dispatch({ type: "mode", mode: "after" })}
                  />
                )}
              </Show>
            )}
          </Show>
          <Button type="button" variant="neutral" onClick={props.back}>
            {props.t("back")}
          </Button>
        </footer>
      </Show>
    </section>
  )
}

export default function SchemaPage(props: DiagramProps & { packageView?: JSX.Element }) {
  const changes = () => {
    const current = props.state()

    if (current.status === "ready") return current.comparison?.changes
  }

  return (
    <div class="loginom-schema-content">
      <p class="loginom-schema-muted">{props.t("loginom")}</p>
      <h1>
        <Show when={changes()} fallback={props.t("packages")}>
          {(changes) => props.t("schema.changesTitle", { name: changes().packageName })}
        </Show>
      </h1>
      {props.packageView}
      <SchemaDiagram {...props} />
    </div>
  )
}

export function SelectedPackageDiagram(props: {
  entry: PackageSelection
  renderVariables: (nodeAction: (guid: string) => (() => void) | undefined) => JSX.Element
}) {
  const ctx = usePlugin<typeof definition>()
  let diagram: HTMLDivElement | undefined

  const model = createSchemaModel(async (request, lifetime) => {
    if ("file" in request) {
      const { maxPackageBytes, savedPackageSchema } = await import("@loginom-ai-agent/loginom-host/package-schema")
      const { file } = request

      lifetime.throwIfAborted()

      if (file.size > maxPackageBytes) throw Error("PACKAGE_SCHEMA_TOO_LARGE")
      const bytes = new Uint8Array(await file.arrayBuffer())

      lifetime.throwIfAborted()

      return { snapshot: await savedPackageSchema(file.name, bytes) }
    }

    if (!("path" in request)) return { snapshot: null }

    return readStoredSchema(() => ctx.servers.get(request.serverID), request, lifetime)
  })

  onMount(() => {
    const entry = props.entry

    model.load(entry.kind === "file"
      ? { file: entry.file }
      : { serverID: entry.connection.server, generation: entry.connection.generation, path: entry.package.path })
  })

  function nodeAction(guid: string) {
    const state = model.state()

    if (state.status !== "ready" || !locateSavedNode(state.snapshot, guid)) return

    return () => {
      model.dispatch({ type: "focus", guid })
      diagram?.scrollIntoView({ block: "start" })
    }
  }

  return (
    <>
      <div ref={diagram}><SchemaDiagram {...model} t={ctx.t} embedded /></div>
      {props.renderVariables(nodeAction)}
    </>
  )
}

type StoredTarget = { document_id: string; workflow_id: string }

export type StoredSettings = { snapshot?: Snapshot; unsaved?: boolean; reading?: boolean }

export type BesideTarget = SessionTarget & { preview?: { client: unknown; snapshot: LoadResult["snapshot"] } }

/** The diagram next to the conversation. It reads again when a turn settles and never blanks what is on screen. */
export function BesideSchema(props: {
  session: MountedSession
  target: Accessor<BesideTarget>
  read: (request: SessionRequest, signal: AbortSignal) => Promise<LoadResult>
  readStored: (request: SessionRequest, target: StoredTarget, steps: number) => Promise<StoredSettings>
  readSavedPackage: (request: SessionRequest, path: string, steps: number) => Promise<LoadResult["snapshot"]>
  generation: () => number | undefined
  watchConnection: () => void
  leave: (drawer: ReturnType<typeof useDrawer>) => void
}) {
  // The saved package is read over the connection, which is watched while the panel shows.
  props.watchConnection()
  const ctx = usePlugin<typeof definition>()
  const drawer = useDrawer()
  const idle = () => props.session.server.data.session.status(props.session.id) === "idle"

  const model = createSchemaModel(async (request, signal) => {
    if (!("sessionID" in request)) return { snapshot: null }
    const preview = props.target().preview

    if (preview && preview.client === props.session.server.client) return { snapshot: preview.snapshot }

    const result = await props.read(request, signal).catch((): LoadResult => ({ snapshot: null }))

    if (result.snapshot?.source === "window" || !idle()) return result
    // Without a live window the package this conversation saved stands in, read only between turns.
    const path = savedPackage(messages(), revert())

    if (!path) return result
    const snapshot = await props.readSavedPackage(request, path, finishedSteps())

    if (snapshot?.source !== "saved") return result
    const node = request.node

    // A step's node is looked up by its GUID, so the stored file stands for the workflow the step named.
    return {
      snapshot: node
        ? { ...snapshot, target: { document_id: node.document_id, workflow_id: node.workflow_id } }
        : snapshot,
    }
  })

  const messages = () => props.session.server.data.session.message.list(props.session.id)
  const revert = () => props.session.server.data.session.get(props.session.id)?.revert?.messageID

  const finishedSteps = createMemo(
    () =>
      props.session.server.data.session.message
        .list(props.session.id)
        .flatMap((message) => (message.type === "assistant" ? message.content : []))
        .filter(
          (part) =>
            part.type === "tool" &&
            part.name.startsWith("loginom_") &&
            (part.state.status === "completed" || part.state.status === "error"),
        ).length,
  )

  const [stored, setStored] = createSignal<StoredSettings & { key: string }>()

  // The saved package is read only when the person picks a node, and only between turns.
  const picked = () => {
    const state = model.state()

    if (!idle() || state.status !== "ready" || state.snapshot.source !== "window" || state.selected === undefined) return
    const { document_id, workflow_id, nodes } = state.snapshot.workflow
    const guid = nodes[state.selected]?.guid

    if (!guid || !("sessionID" in state.request)) return
    const target = { document_id, workflow_id }
    const steps = finishedSteps()

    return { request: state.request, target, steps, key: JSON.stringify([props.session.id, target, guid, steps]) }
  }

  createKeyed(
    picked,
    ({ request, target, steps, key }) => {
      setStored({ key, reading: true })
      void props.readStored(request, target, steps).then(
        (result) => setStored((current) => (current?.key === key ? { key, ...result } : current)),
        () => setStored((current) => (current?.key === key ? { key } : current)),
      )
    },
    { equals: (a, b) => a?.key === b?.key, otherwise: () => setStored(undefined) },
  )

  const marks = createMemo(() => {
    const data = props.session.server.data.session
    const id = props.session.id

    return nodeMarks(data.message.list(id), data.get(id)?.revert?.messageID)
  })

  createKeyed(
    () => ({
      id: props.session.id,
      client: props.session.server.client,
      target: props.target(),
      // The connection can appear after the panel, as when the app has just started.
      generation: props.generation(),
    }),
    ({ target }) => {
      const { preview: _preview, ...focus } = target

      model.load({
        sessionID: props.session.id,
        serverID: props.session.server.id,
        directory: props.session.directory,
        ...focus,
      })
    },
    {
      equals: (a, b) =>
        a.id === b.id && a.client === b.client && a.target === b.target && a.generation === b.generation,
    },
  )

  // Changes when a step finishes or a turn ends, which is when the package may have changed.
  createKeyed(
    () => `${props.session.server.data.session.status(props.session.id)}:${finishedSteps()}`,
    () => model.refresh(),
  )

  return (
    <div
      class="loginom-schema-beside"
      data-scrollable={drawer ? "" : undefined}
      ref={(element) => {
        // A listener on the panel itself runs before the document's; a tooltip inside has already taken its Escape.
        const escape = (event: KeyboardEvent) => {
          if (event.key !== "Escape" || event.defaultPrevented) return
          event.preventDefault()
          props.leave(drawer)
        }

        element.addEventListener("keydown", escape)
        onCleanup(() => element.removeEventListener("keydown", escape))
      }}
    >
      <Show when={drawer}>
        {(mobile) => (
          <div class="loginom-schema-beside-back">
            <Button type="button" size="small" variant="neutral" onClick={() => mobile().close()}>
              <Icon name="outline-chevron-left" size="small" />
              {ctx.t("schema.toChat")}
            </Button>
          </div>
        )}
      </Show>
      <SchemaDiagram
        {...model}
        t={ctx.t}
        fit
        marks={marks()}
        stored={stored()}
        emptyText={ctx.t(emptyDiagramText(messages(), !idle(), revert()))}
      />
    </div>
  )
}

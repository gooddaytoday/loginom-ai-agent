import type { PackageReviewSchemas } from "@loginom-ai-agent/loginom-host/package-review"
import type en from "./i18n/en"
import { importSourceLabel, uploadName } from "./import-source-label"
import { columnName, readableValue } from "./readable-value"

type Snapshot = PackageReviewSchemas["before"]

type SnapshotEntry = Snapshot["nodes"][number]

type Endpoint = Snapshot["links"][number]["source"]

export type TranslateFacts = (key: keyof typeof en, params?: Record<string, string>) => string

type Fact = { label: string; value: string; identity?: string; withPorts?: string; replaced?: string }

type Facts = Map<string, Fact>

export type FactRow = { label: string; before?: string; after?: string; same: boolean }

export type Direction = SnapshotEntry["ports"][number]["direction"]

type SettingValueLabels = Readonly<Partial<Record<string, keyof typeof en>>>

const settingValueLabels: SettingValueLabels = Object.freeze({
  frtEqual: "facts.equal",
  frtNotEqual: "facts.notEqual",
  frtLess: "facts.less",
  frtLessOrEqual: "facts.lessOrEqual",
  frtGreater: "facts.greater",
  frtGreaterOrEqual: "facts.greaterOrEqual",
  frtBetween: "facts.between",
  frtNotStartingWith: "facts.notStartingWith",
  frtIsNull: "facts.isNull",
  frtIsNotNull: "facts.isNotNull",
  frtIsTrue: "facts.isTrue",
  frtIsFalse: "facts.isFalse",
  gdSum: "facts.sum",
  gdMin: "facts.min",
  gdMax: "facts.max",
  gdCount: "facts.count",
  gdAvg: "facts.average",
  "\t": "facts.tab",
  " ": "facts.space",
  ";": "facts.semicolon",
  ",": "facts.comma",
})

function settingValue(value: string, t: TranslateFacts) {
  const key = Object.hasOwn(settingValueLabels, value) ? settingValueLabels[value] : undefined

  return key ? t(key) : value
}

function settings(entry: SnapshotEntry, t: TranslateFacts, locale: string): Facts {
  const column = (name: string) => columnName(entry.field_labels, name)
  const read = (stored: string) => readableValue(stored, locale)
  const result: Facts = new Map()

  const add = (key: keyof typeof en, value: string | undefined, identity?: string) => {
    if (value !== undefined) result.set(key, { label: t(key), value: value || t("facts.empty"), identity })
  }

  if (entry.filter_conditions) {
    const conditions = entry.filter_conditions.map(
      ({ field, relation, join, value, lower_bound, upper_bound }, index) => {
        const prefix = index ? t(join === "ctOr" ? "facts.or" : "facts.and") + " " : ""

        const operand =
          lower_bound !== undefined || upper_bound !== undefined
            ? t("facts.bounds", { lower: read(lower_bound ?? "—"), upper: read(upper_bound ?? "—") })
            : value === null ? value : read(value)

        return prefix + [column(field), settingValue(relation, t), operand].filter((part) => part != null).join(" ")
      },
    )

    const condition = conditions.join(" ")
    add(
      "facts.condition",
      entry.hidden_filter_changed ? t("facts.hiddenConditionChanged", { condition }) : condition,
      JSON.stringify(entry.filter_conditions),
    )
  }

  if (entry.grouping_fields) {
    const group = entry.grouping_fields.filter((field) => field.role === "group")
    const measures = entry.grouping_fields.filter((field) => field.role === "measure")
    add("facts.group", group.map(({ field }) => column(field)).join(", "))
    add(
      "facts.measures",
      measures
        .map(({ field, functions }) => {
          if (!functions) return column(field)

          const labels = functions.split(/\s+/).map((name) => settingValue(name, t))

          return `${column(field)} — ${labels.join(", ")}`
        })
        .join(", "),
      JSON.stringify(measures),
    )
  }

  const file = importSourceLabel(entry.text_import?.file_or_url)
  add(
    "facts.file",
    entry.text_import?.hidden_source_changed
      ? t("facts.hiddenSourceChanged", { source: file || t("facts.empty") })
      : file,
  )
  const separator = entry.text_import?.column_separator
  add("facts.separator", separator === undefined ? undefined : settingValue(separator, t))

  for (const { name, expression } of entry.expressions ?? []) {
    result.set(`formula ${name}`, { label: t("facts.formula", { name }), value: expression })
  }

  add("facts.joinKeys", entry.join_keys?.map((key) => `${column(key.left)} = ${column(key.right)}`).join("; "))
  add(
    "facts.sort",
    entry.sort_fields
      ?.map((item) => (item.descending ? `${column(item.field)} ${t("facts.descending")}` : column(item.field)))
      .join(", "),
  )

  return result
}

type Peer = { node: string; port: string; label: string; portName?: string }

export function portLabel(direction: Direction, t: TranslateFacts, name?: string) {
  return name
    ? t(direction === "input" ? "facts.namedInput" : "facts.namedOutput", { name })
    : t(direction === "input" ? "facts.input" : "facts.output")
}

/** The comparison names every node of the scenario, so an empty name is a source outside of it. */
export function peerLabel(value: string, t: TranslateFacts, portName?: string) {
  if (!value) return t("facts.outside")
  const label = uploadName(value)

  return portName ? t("facts.connectedPort", { name: label, port: portName }) : t("facts.quoted", { name: label })
}

function portFact(direction: Direction, peers: readonly Peer[], t: TranslateFacts, name?: string): Fact {
  const ordered = peers.toSorted((a, b) => a.node.localeCompare(b.node) || a.port.localeCompare(b.port))

  const peersText = (includePorts: boolean) =>
    t(direction === "input" ? "facts.from" : "facts.to", {
      nodes: ordered
        .map(({ label, portName }) => peerLabel(label, t, includePorts ? portName : undefined))
        .join(", "),
    })

  const value = ordered.length ? peersText(false) : t("facts.disconnected")
  const withPorts = ordered.some(({ portName }) => portName) ? peersText(true) : undefined

  return {
    label: portLabel(direction, t, name),
    value,
    withPorts,
    replaced: t("facts.anotherLink", { peers: withPorts ?? value }),
    identity: JSON.stringify(ordered.map(({ node, port }) => [node, port])),
  }
}

const components: Readonly<Partial<Record<string, keyof typeof en>>> = Object.freeze({
  TBGFilterDataEngine: "facts.component.filter",
  TBGGroupDataEngine: "facts.component.group",
  TBGUnionDataEngine: "facts.component.union",
  TBGImportTextFile: "facts.component.import",
  TBGExportTextFile: "facts.component.export",
  TBGCalcData: "facts.component.calculator",
  TBGModelGenericComponentEngine: "facts.component.submodel",
})

type SnapshotNode = { label: string; component?: string; settings: Facts; ports: Facts }

function snapshot(graph: Snapshot, t: TranslateFacts, locale: string) {
  const result = new Map<string, SnapshotNode>()
  const entries = new Map(graph.nodes.map((node) => [node.guid, node]))
  const connections = new Map<string, Peer[]>()
  const key = (node: string, direction: Direction, port: string) => JSON.stringify([node, direction, port])

  const connect = (direction: Direction, own: Endpoint, other: Endpoint) => {
    const id = key(own.node_guid, direction, own.port_guid)
    const endpoint = entries.get(other.node_guid)

    const peer = {
      node: other.node_guid,
      port: other.port_guid,
      label: endpoint?.label ?? "",
      portName: endpoint?.ports.find(({ guid, direction: side }) => guid === other.port_guid && side !== direction)
        ?.name,
    }

    const peers = connections.get(id)

    if (peers) peers.push(peer)
    else connections.set(id, [peer])
  }

  for (const { source, target } of graph.links) {
    connect("output", source, target)
    connect("input", target, source)
  }

  for (const node of graph.nodes) {
    const ports: Facts = new Map()

    for (const port of node.ports) {
      if (!port.guid) continue
      const peers = connections.get(key(node.guid, port.direction, port.guid)) ?? []
      ports.set(JSON.stringify([port.direction, port.guid]), portFact(port.direction, peers, t, port.name))
    }

    const componentKey = node.component && Object.hasOwn(components, node.component) && components[node.component]
    result.set(node.guid, {
      label: uploadName(node.label),
      component: componentKey ? t(componentKey) : node.component,
      settings: settings(node, t, locale),
      ports,
    })
  }

  return result
}

export function snapshotFacts(pair: PackageReviewSchemas | undefined, t: TranslateFacts, locale: string) {
  if (pair) return { before: snapshot(pair.before, t, locale), after: snapshot(pair.after, t, locale) }
}

export function compareFacts(before?: Facts, after?: Facts): FactRow[] {
  const keys = new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])

  return [...keys].flatMap((key) => {
    const left = before?.get(key)
    const right = after?.get(key)

    if (!left && !right) return []
    const renamed = left && right && left.label !== right.label
    const rerouted = left && right && left.value === right.value && left.identity !== right.identity
    const beforeValue = rerouted ? (left.withPorts ?? left.value) : left?.value
    const named = rerouted ? (right.withPorts ?? right.value) : right?.value
    const afterValue = rerouted && named === beforeValue ? (right.replaced ?? named) : named

    return [
      {
        label: right?.label ?? left?.label ?? "",
        before: renamed ? `${left.label}: ${beforeValue}` : beforeValue,
        after: renamed ? `${right.label}: ${afterValue}` : afterValue,
        same: !!left && !!right && !renamed && left.value === right.value && left.identity === right.identity,
      },
    ]
  })
}

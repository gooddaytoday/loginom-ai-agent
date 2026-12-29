import type { Endpoint, Graph, Node, Port } from "./contract"

export const cardWidth = 152

export const cardHeight = 108

const padding = 28

const pitch = cardWidth + 68

const cardGap = 16

// The input and the output node of every saved submodel.
export const boundaryGuids = ["da493381-d79a-3458-8192-b3fa1602118b", "0227b0f2-f56a-3ccd-9002-2addf19da5bb"]

const hiddenDataPorts = ["78ce58f4-e818-3754-bc2e-6af868677420", "455b65c3-0587-3a9c-b47e-9b0d285bff3c"]

function layout(nodes: readonly Node[]) {
  const positioned = nodes
    .flatMap((node, index) => (node.position ? [{ ...node.position, index }] : []))
    .toSorted((left, right) => left.x - right.x || left.y - right.y)

  const minX = positioned.length ? Math.min(...positioned.map((point) => point.x)) : 0
  const minY = positioned.length ? Math.min(...positioned.map((point) => point.y)) : 0
  const placed = new Map<number, { x: number; y: number }>()
  const ordered: { x: number; y: number }[] = []
  let shift = 0

  for (const point of positioned) {
    const originalX = point.x - minX + padding
    const y = point.y - minY + padding
    let x = originalX + shift

    for (let index = ordered.length - 1; index >= 0; index--) {
      const previous = ordered[index]
      const clearX = previous.x + cardWidth + cardGap

      if (clearX <= x) break

      if (Math.abs(previous.y - y) < cardHeight + cardGap) {
        x = clearX
        break
      }
    }

    shift = x - originalX
    placed.set(point.index, { x, y })
    ordered.push({ x, y })
  }

  let fallbackX = ordered.length ? (ordered.at(-1)?.x ?? padding) + pitch : padding

  return nodes.map((_node, index) => {
    const positioned = placed.get(index)

    if (positioned) return positioned
    const point = { x: fallbackX, y: padding }
    fallbackX += pitch

    return point
  })
}

function boundary(parent: Node, role: "input" | "output"): Node {
  const direction = role === "input" ? "output" : "input"

  return {
    guid: parent.guid,
    type: "",
    label: "",
    position: null,
    boundary_role: role,
    ports: parent.ports.filter((port) => port.direction === role).map((port) => ({ ...port, direction })),
  }
}

/** The same graph in at most `columns` columns: a long chain continues on the next row, parallel branches stack. */
export function arrange(graph: Graph, columns: number): Graph {
  const depth = new Map(graph.nodes.map((node) => [node.guid, 0]))

  // Longest path from a source; the pass limit keeps a malformed cycle finite.
  for (let pass = 0, moved = true; moved && pass < graph.nodes.length; pass++) {
    moved = false

    for (const link of graph.links) {
      const from = depth.get(link.source.node_guid)
      const to = depth.get(link.target.node_guid)

      if (from === undefined || to === undefined || to > from) continue
      depth.set(link.target.node_guid, from + 1)
      moved = true
    }
  }

  const layers = new Map<number, number[]>()

  const ordered = graph.nodes
    .map((node, index) => ({ node, index }))
    .toSorted((a, b) => (a.node.position?.y ?? 0) - (b.node.position?.y ?? 0))

  for (const { node, index } of ordered) {
    const layer = depth.get(node.guid) ?? 0
    layers.set(layer, [...(layers.get(layer) ?? []), index])
  }

  const positions = new Map<number, { x: number; y: number }>()
  const row = cardHeight + cardGap
  let top = 0
  let tallest = 0

  for (const [order, [, members]] of [...layers].toSorted((a, b) => a[0] - b[0]).entries()) {
    if (order && order % columns === 0) {
      top += tallest * row + cardGap * 2
      tallest = 0
    }

    tallest = Math.max(tallest, members.length)

    for (const [place, index] of members.entries()) {
      positions.set(index, { x: (order % columns) * pitch, y: top + place * row })
    }
  }

  return { ...graph, nodes: graph.nodes.map((node, index) => ({ ...node, position: positions.get(index) ?? null })) }
}

export function buildDiagram(graph: Graph, parent?: Node) {
  const positions = layout(graph.nodes)
  const right = Math.max(padding, ...positions.map((point) => point.x))
  const addInput = parent && !graph.nodes.some((node) => node.boundary_role === "input")
  const addOutput = parent && !graph.nodes.some((node) => node.boundary_role === "output")

  const nodes = [
    ...graph.nodes.map((node, index) => ({
      node,
      index,
      x: positions[index].x + (addInput ? pitch : 0),
      y: positions[index].y,
      virtual: false,
    })),
    ...(addInput ? [{ node: boundary(parent, "input"), x: padding, y: padding, virtual: true }] : []),
    ...(addOutput
      ? [{ node: boundary(parent, "output"), x: right + (addInput ? 2 : 1) * pitch, y: padding, virtual: true }]
      : []),
  ].map((entry) => {
    const visible = entry.node.ports.filter(
      (port) => ["workflow", "data", "tree"].includes(port.kind) && !hiddenDataPorts.includes(port.guid ?? ""),
    )

    const ports = (direction: Port["direction"]) => {
      const matching = visible.filter((port) => port.direction === direction)

      return matching.map((port, index) => ({
        port,
        x: entry.x + (direction === "output" ? cardWidth : 0),
        y: entry.y + (cardHeight * (index + 1)) / (matching.length + 1),
      }))
    }

    return { ...entry, inputs: ports("input"), outputs: ports("output") }
  })

  const byGuid = new Map(
    nodes.flatMap((entry) => (entry.node.guid && !entry.virtual ? [[entry.node.guid, entry]] : [])),
  )

  const edge = (endpoint: Endpoint, direction: "input" | "output") => {
    const entry =
      (endpoint.node_guid && byGuid.get(endpoint.node_guid)) ||
      ((!endpoint.node_guid || endpoint.node_guid === parent?.guid || boundaryGuids.includes(endpoint.node_guid)) &&
        nodes.find((entry) => entry.virtual && entry.node.boundary_role !== direction))

    if (!entry) return
    const ports = direction === "input" ? entry.inputs : entry.outputs

    const port = endpoint.port_guid
      ? ports.find((item) => item.port.guid === endpoint.port_guid)
      : ports.find((item) => item.port.index === endpoint.index && item.port.kind === endpoint.kind)

    if (port) return { entry, port }
  }

  const links = graph.links.flatMap((link) => {
    const source = edge(link.source, "output")
    const target = edge(link.target, "input")

    if (!source || !target) return []

    const bend = Math.max(32, Math.min(90, Math.abs(target.port.x - source.port.x) / 2))

    const curve = { from: source.port, to: target.port, bend }
    const steps = 16
    // Pad the chords by the cubic's maximum horizontal interpolation error.
    const error = (0.75 * Math.abs(curve.to.x - curve.from.x - 3 * bend)) / steps ** 2
    const points = Array.from({ length: steps + 1 }, (_, step) => linkPoint(curve, step / steps))

    const segments = points.slice(1).map((end, index) => {
      const start = points[index]

      return {
        left: Math.min(start.x, end.x) - error,
        right: Math.max(start.x, end.x) + error,
        top: Math.min(start.y, end.y),
        bottom: Math.max(start.y, end.y),
      }
    })

    return [{ source, target, link, curve, segments }]
  })

  return {
    width: Math.max(0, ...nodes.map((entry) => entry.x + cardWidth)) + padding,
    height: Math.max(cardHeight + padding, ...nodes.map((entry) => entry.y + cardHeight)) + padding,
    nodes,
    links,
  }
}

export type Diagram = ReturnType<typeof buildDiagram>

/** Below this a card cannot hold a readable name. */
export const smallestScale = 0.6

/** How far a diagram shrinks to fit the panel's width; the rest scrolls down. It is never enlarged. */
export function fitScale(diagram: { width: number }, width: number) {
  if (width <= 0) return 1

  return Math.max(smallestScale, Math.min(1, width / diagram.width))
}

/** Columns that still fit a panel of this width at the smallest readable size. */
export function fitColumns(width: number) {
  return Math.max(1, Math.floor((width / smallestScale - padding * 2 + pitch - cardWidth) / pitch))
}

export type LinkLabelAnchor = { x: number; y: number; width: number; compact: boolean }

function linkPoint(
  curve: { from: { x: number; y: number }; to: { x: number; y: number }; bend: number },
  step: number,
) {
  const rest = 1 - step
  const targetWeight = step ** 2 * (3 - 2 * step)

  return {
    x: curve.from.x + (curve.to.x - curve.from.x) * targetWeight + 3 * curve.bend * rest * step * (rest - step),
    y: curve.from.y + (curve.to.y - curve.from.y) * targetWeight,
  }
}

export function linkLabelAnchor(
  diagram: Diagram,
  link: Diagram["links"][number],
  width: number | undefined,
  occupied: readonly LinkLabelAnchor[],
): LinkLabelAnchor | undefined {
  const points = [0.5, 0.375, 0.625, 0.25, 0.75, 0.125, 0.875].map((step) => linkPoint(link.curve, step))

  const fits = (point: (typeof points)[number], halfWidth: number) =>
    point.x >= halfWidth &&
    point.x <= diagram.width - halfWidth &&
    diagram.nodes.every(
      (node) =>
        point.x + halfWidth <= node.x - 4 ||
        point.x - halfWidth >= node.x + cardWidth + 4 ||
        point.y + 12 <= node.y - 4 ||
        point.y - 12 >= node.y + cardHeight + 4,
    ) &&
    occupied.every(
      (label) => Math.abs(label.x - point.x) >= label.width / 2 + halfWidth + 4 || Math.abs(label.y - point.y) >= 28,
    ) &&
    diagram.links.every(
      (other) =>
        other === link ||
        other.segments.every(
          (segment) =>
            point.x + halfWidth + 1 < segment.left ||
            point.x - halfWidth - 1 > segment.right ||
            point.y + 13 < segment.top ||
            point.y - 13 > segment.bottom,
        ),
    )

  if (width !== undefined) {
    const point = points.find((point) => fits(point, width / 2))

    if (point) return { ...point, width, compact: false }
  }

  const point = points.find((point) => fits(point, 12))

  if (point) return { ...point, width: 24, compact: true }
}

// Components the Loginom runtime knows, by the stem of their names. A saved package names a component by its engine
// class (`TBGFilterDataEngine`); the window by the runtime's handler id (`transform.filter_data`) or, for a component
// without a handler, by its icon class (`bg-vendor-icon-filterdata`). The engine class without `TBG` and its `Engine`
// suffix is that icon name. An engine class shared by several components, such as `TBGCustomModelComponentEngine`,
// names none of them.
const components = [
  ["loop", "control.loop"],
  ["modelgeneric", "control.supernode"],
  ["replacevariables", "variables.replace"],
  ["unionvariables", "variables.column_union"],
  ["calcvariables", "variables.calculator"],
  ["datatovariables", "variables.from_table"],
  ["variablestodata", "variables.to_table"],
  ["modelvariables", "variables.user"],
  ["enrichdata", "transform.enrich_data"],
  ["quality", "research.quality"],
  ["dbimport", "imports.database"],
  ["importnative", "imports.lgd"],
  ["exportnative", "exports.lgd"],
  ["coarseclasses", "preprocessing.coarse_classes"],
  ["factoranalysis", "research.factor_analysis"],
  ["datatotree", "trees.from_table"],
  ["treetojson", "trees.to_json"],
  ["assnrules", "datamining.assn_rules"],
  ["smoothing", "preprocessing.smoothing"],
  ["binning", "preprocessing.binning"],
  ["jsontotree", "trees.from_json"],
  ["treetodata", "trees.to_table"],
  ["sampling", "preprocessing.sampling"],
  ["partition", "preprocessing.data_partition"],
  ["elimoutlier", "preprocessing.elim_outlier"],
  ["logregression", "datamining.log_regression"],
  ["autocorrelation", "research.auto_correlation"],
  ["corranalysis", "research.corr_analysis"],
  ["restclient", "integration.rest_request"],
  ["wsdlclient", "integration.soap_request"],
  ["linregression", "datamining.lin_regression"],
  ["clusterization", "datamining.clustering"],
  ["crosstab", "transform.cross_table"],
  ["duplicates", "research.duplicates"],
  ["datarecovery", "preprocessing.data_recovery"],
  ["exportexcelfile", "exports.excel"],
  ["exporttextfile", "exports.text"],
  ["importexcelfile", "imports.excel"],
  ["importtextfile", "imports.text"],
  ["calcdata", "transform.calculator"],
  ["reformcolumns", "transform.reform_columns"],
  ["filterdata", "transform.filter_data"],
  ["groupdata", "transform.group_data"],
  ["replacecolumns", "transform.replace_columns"],
  ["slidingwindow", "transform.sliding_window"],
  ["datereform", "transform.date_time"],
  ["columnflipping", "transform.collapse_columns"],
  ["sorting", "transform.sorting"],
  ["ungroupdata", "transform.ungroup_data"],
  ["joindata", "transform.join_data"],
  ["coluniondata", "transform.col_union_data"],
  ["uniondata", "transform.union_data"],
  ["javascript", "programming.javascript"],
  ["condition", "control.condition"],
  ["python", "programming.python"],
] as const

export function componentKey(node: Node) {
  if (node.boundary_role === "input") return "submodelInput"

  const stem = node.type
    .replace(/^bg-vendor-icon-/, "")
    .replace(/^TBG(.+?)(?:ComponentEngine|Engine|Component)?$/, "$1")
    .toLowerCase()

  if (node.boundary_role === "output" || stem === "nullvendor" || node.type === "control.supernode_output")
    return "submodelOutput"

  return components.find(([key, id]) => key === stem || id === node.type)?.[0]
}

/** The translation key of the Loginom component's name; a component Loginom help does not name is never shown by its code. */
export function componentName(node: Node) {
  const key = componentKey(node)

  if (key === "submodelInput" || key === "submodelOutput") return key

  return key ? (`component.${key}` as const) : "componentUnknown"
}

export function nativePortKey(node: Node, port: Port) {
  const output = port.direction === "output"

  switch (componentKey(node)) {
    case "filterdata":
      return output ? (port.index === 0 ? "filterMatch" : "filterMiss") : "filterInput"
    case "importtextfile":
      return output ? "dataset" : undefined
    case "exportexcelfile":
      return output ? undefined : "dataSource"
    case "joindata":
      return output ? "dataset" : port.index === 0 ? "leftTable" : "rightTable"
    case "groupdata":
      return output ? "dataset" : "filterInput"
  }
}

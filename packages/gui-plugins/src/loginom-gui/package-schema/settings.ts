import type { Plugin } from "@opencode/plugin/gui"
import type definition from "../index"
import { importSourceLabel } from "../import-source-label"
import type { Graph, Node, Snapshot, Workflow } from "./contract"
import { componentKey } from "./graph"

type Translate = Parameters<Plugin.Setup<typeof definition>>[0]["t"]

const relations = [
  ["frtEqual", "="],
  ["frtNotEqual", "≠"],
  ["frtGreater", ">"],
  ["frtGreaterOrEqual", "≥"],
  ["frtLess", "<"],
  ["frtLessOrEqual", "≤"],
] as const

const unaryOperations = [
  ["frtIsTrue", "true"],
  ["frtIsFalse", "false"],
  ["frtIsNull", "emptyValue"],
  ["frtIsNotNull", "nonEmptyValue"],
] as const

// Conditions Loginom help names in words. A saved package stores them as `frt` codes; `frtBetween` and
// `frtNotStartingWith` occur in the repository's packages, and the others follow their pattern.
const wordRelations = [
  ["frtBetween", "relation.between"],
  ["frtNotBetween", "relation.notBetween"],
  ["frtInList", "relation.inList"],
  ["frtNotInList", "relation.notInList"],
  ["frtContains", "relation.contains"],
  ["frtNotContains", "relation.notContains"],
  ["frtStartingWith", "relation.startsWith"],
  ["frtNotStartingWith", "relation.notStartsWith"],
  ["frtEndingWith", "relation.endsWith"],
  ["frtNotEndingWith", "relation.notEndsWith"],
] as const

const aggregates = [
  ["gdSum", "sum"],
  ["gdAvg", "average"],
  ["gdCount", "count"],
  ["gdMin", "minimum"],
  ["gdMax", "maximum"],
  ["gdMedian", "median"],
  ["gdMode", "mode"],
  ["gdStdDev", "standardDeviation"],
  ["gdUniqueCount", "uniqueCount"],
  ["gdNullCount", "nullCount"],
  ["gdFirst", "firstValue"],
  ["gdLast", "lastValue"],
  ["gdOnly", "onlyValue"],
  ["gdConcat", "valueList"],
] as const

export function settings(node: Node, translate: Translate) {
  const conditions = node.filter_conditions
    ?.map((condition, index) => {
      const operation =
        unaryOperations.find(([code]) => code === condition.relation)?.[1] ??
        wordRelations.find(([code]) => code === condition.relation)?.[1]

      const symbol = relations.find(([code]) => code === condition.relation)?.[1]

      // An interval condition has two bounds and no single value.
      const operand =
        condition.lower_bound !== undefined || condition.upper_bound !== undefined
          ? translate("relation.range", { lower: condition.lower_bound ?? "…", upper: condition.upper_bound ?? "…" })
          : condition.value

      return [
        index ? translate(condition.join === "ctOr" ? "or" : "and") : undefined,
        condition.field,
        operation ? translate(operation) : (symbol ?? translate("relation.unknown")),
        operand,
      ]
        .filter((part) => part != null && part !== "")
        .join(" ")
    })
    .join(" ")

  const groups = node.grouping_fields
    ?.filter((field) => field.role === "group")
    .map((field) => field.field)
    .join(", ")

  const measures = node.grouping_fields
    ?.filter((field) => field.role === "measure")
    .map((field) => {
      const functions = field.functions
        ?.match(/\w+/g)
        ?.map((name) => {
          const key = aggregates.find(([code]) => code === name)?.[1]

          return key ? translate(key) : name
        })
        .join(", ")

      return functions ? `${field.field} · ${functions}` : field.field
    })
    .join("; ")

  let separator = node.text_import?.column_separator

  if (separator === "\t") separator = translate("tab")
  else if (separator === " ") separator = translate("space")

  const formulas = (node.expressions ?? []).map((entry) => ({
    label: translate("formula", { name: entry.name }),
    value: entry.expression,
  }))

  const joinKeys = node.join_keys?.map((key) => `${key.left} = ${key.right}`).join("; ")

  const sortedBy = node.sort_fields
    ?.map((entry) => (entry.descending ? `${entry.field} ${translate("sort.descending")}` : entry.field))
    .join(", ")

  return [
    ...formulas,
    { label: translate("joinKeys"), value: joinKeys || undefined },
    { label: translate("sortedBy"), value: sortedBy || undefined },
    { label: translate("condition"), value: conditions || undefined },
    { label: translate("keys"), value: groups || undefined },
    { label: translate("measures"), value: measures || undefined },
    { label: translate("file"), value: importSourceLabel(node.text_import?.file_or_url) },
    { label: translate("separator"), value: separator },
  ].filter((setting) => setting.value !== undefined)
}

/** Rows the last run passed into and out of a node. A side with any unknown count is left unsaid. */
export function rowFlow(graph: Pick<Graph, "links">, node: Node) {
  const side = (end: "source" | "target") => {
    const ports = new Map<string, number | undefined>()

    for (const link of graph.links) {
      const own = link[end]

      if (!node.guid || own.node_guid !== node.guid || own.kind !== "data") continue
      ports.set(own.port_guid ?? String(own.index), link.last_execution_row_count)
    }

    const counts = [...ports.values()]
    const known = counts.filter((count) => count !== undefined)

    return counts.length && known.length === counts.length ? known : undefined
  }

  return { input: side("target"), output: side("source") }
}

function allNodes(workflows: readonly Workflow[]): Node[] {
  return workflows.flatMap((workflow) => [...workflow.nodes, ...allNodes(workflow.submodels)])
}

/** The live window diagram carries no node settings; the last saved package does. */
export function withSavedSettings(snapshot: Snapshot, saved: Snapshot | null): Snapshot {
  if (snapshot.source !== "window" || saved?.source !== "saved") return snapshot
  const stored = new Map(allNodes(saved.workflows).map((node) => [node.guid, node]))

  const nodes = snapshot.workflow.nodes.map((node) => {
    const match = node.guid ? stored.get(node.guid) : undefined

    if (!match || componentKey(match) !== componentKey(node)) return node
    const { filter_conditions, grouping_fields, text_import, expressions, join_keys, sort_fields } = match

    return {
      ...node,
      ...{ filter_conditions, grouping_fields, text_import, expressions, join_keys, sort_fields },
    }
  })

  return { ...snapshot, workflow: { ...snapshot.workflow, nodes } }
}

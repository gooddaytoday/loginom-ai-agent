import type { Plugin } from "@opencode/plugin/gui"
import type definition from "../index"
import { importSourceLabel } from "../import-source-label"
import type { Node } from "./contract"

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

  return [
    { label: translate("condition"), value: conditions || undefined },
    { label: translate("keys"), value: groups || undefined },
    { label: translate("measures"), value: measures || undefined },
    { label: translate("file"), value: importSourceLabel(node.text_import?.file_or_url) },
    { label: translate("separator"), value: separator },
  ].filter((setting) => setting.value !== undefined)
}

export const crossTableChecks = ["input", "crosstable", "graph", "export", "result", "sequence"]

export const nodeCaseIds = [
  "crosstable-fixed-sum", "crosstable-sliding-average", "crosstable-reconfigure",
  "crosstable-multi-row-keys", "crosstable-min-max", "crosstable-sliding-source-refresh",
  "crosstable-string-counts-null", "crosstable-column-cartesian", "crosstable-multi-facts", "crosstable-local-variable-bindings",
] as const

export const coverageCaseIds = nodeCaseIds.slice(6) as readonly string[]

export function coverageOutputFields(id: string) {
  if (!coverageCaseIds.includes(id)) throw Error(`unsupported coverage case: ${id}`)
  if (id === "crosstable-column-cartesian") return ["A", "B"].flatMap(category => ["web", "shop"].map(channel => ({
    name: `${category}_${channel}`, categories: [category, channel], fact: "Amount", fn: "sum", type: "real",
  })))
  const facts = nodeCase(id).facts
  return (id === "crosstable-local-variable-bindings" ? ["A"] : ["A", "B"]).flatMap(category => facts.flatMap(f => f.functions.map(fn => ({
    name: id === "crosstable-string-counts-null" ? `${category}_${fn === "unique_count" ? "unique" : fn === "null_count" ? "null" : "count"}`
      : id === "crosstable-multi-facts" ? `${category}_${f.name.toLowerCase()}_${fn}` : `${category}_Amount_${fn === "sum" ? "Sum" : "Count"}`,
    categories: [category], fact: f.name, fn, type: ["count", "unique_count", "null_count"].includes(fn) ? "integer" : fn === "sum" ? "real" : f.type,
  }))))
}

export function nodeCase(id: string) {
  if (!(nodeCaseIds as readonly string[]).includes(id)) throw Error(`unsupported node case: ${id}`)
  const coverage = coverageCaseIds.includes(id)
  const facts = id === "crosstable-string-counts-null"
    ? [{ name: "Text", type: "string", functions: ["count", "unique_count", "null_count"], mask: 386 }]
    : id === "crosstable-multi-facts"
      ? [{ name: "Amount", type: "real", functions: ["sum"], mask: 1 }, { name: "Units", type: "integer", functions: ["max"], mask: 8 }]
      : [{ name: "Amount", type: "real", functions: id === "crosstable-local-variable-bindings" ? ["sum", "count"] : ["sum"], mask: id === "crosstable-local-variable-bindings" ? 3 : 1 }]
  return {
    coverage,
    facts,
    dimensions: id === "crosstable-column-cartesian" ? ["Category", "Channel"] : ["Category"],
    keys: id === "crosstable-multi-row-keys" ? ["Region", "Month"] : ["Region"],
    functions: id === "crosstable-min-max" ? ["min", "max"] : id === "crosstable-fixed-sum" || id === "crosstable-multi-row-keys" || id === "crosstable-sliding-source-refresh" ? ["sum"] : ["avg"],
    mode: ["crosstable-sliding-average", "crosstable-sliding-source-refresh", "crosstable-local-variable-bindings"].includes(id) ? "sliding" : "fixed",
    native: coverage || ["crosstable-multi-row-keys", "crosstable-min-max", "crosstable-sliding-source-refresh"].includes(id),
  }
}

export type GenericNodeCase = {
  type: string
  mode: "lag" | "positional" | "left" | "columns"
  engine: string
  imports: Record<string, Record<string, string>>
  output?: Record<string, string>
}

export const genericNodeCases: Record<string, GenericNodeCase> = {
  "sliding-window-lag": {
    type: "transform.sliding_window", mode: "lag", engine: "TBGSlidingWindowEngine",
    imports: { "sales.csv": { Month: "string", Sales: "integer", Price: "real" } },
    output: { Month: "string", Sales_H_3: "integer", Sales_H_2: "integer", Sales_H_1: "integer", Sales: "integer",
      Sales_F_1: "integer", Price_H_1: "real", Price: "real" },
  },
  "col-union-positional": {
    type: "transform.col_union_data", mode: "positional", engine: "TBGColUnionData",
    imports: { "main.csv": { RowID: "integer", Code: "string", Amount: "real" }, "attached.csv": { AttachedID: "integer", Code: "string" } },
    output: { RowID: "integer", MainCode: "string", Amount: "real", AttachedID: "integer", AttachedCode: "string" },
  },
  "enrich-data-left": {
    type: "transform.enrich_data", mode: "left", engine: "TBGEnrichDataEngine",
    imports: { "main.csv": { RowID: "integer", Key: "integer", Amount: "real", Note: "string" },
      "ref-b-duplicates.csv": { Key: "integer", Name: "string", Rate: "real" } },
    output: { RowID: "integer", Key: "integer", Amount: "real", Note: "string", RefName: "string", RefRate: "real" },
  },
  "variables-to-table-columns": { type: "variables.to_table", mode: "columns", engine: "TBGVariablesToDataEngine", imports: {} },
}

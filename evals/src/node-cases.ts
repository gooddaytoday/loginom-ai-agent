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
  mode: "lag" | "positional" | "left" | "columns" | "shares" | "native" | "internal" | "edit" | "pearson"
  variant?: "named" | "composite" | "diff" | "null-shares"
  engine: string
  imports: Record<string, Record<string, string>>
  output?: Record<string, string>
  strictTable?: true
  realTolerances?: Record<string, number>
  sideOutputs?: Record<string, string>[]
}

const readings = { RowID: "integer", X: "real", Note: "string" }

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
  "transform-colunion-named": {
    type: "transform.col_union_data", mode: "positional", variant: "named", engine: "TBGColUnionData",
    imports: { "named-main.csv": { RowID: "integer", Code: "string", Amount: "real" }, "named-attached.csv": { Code: "string", Rate: "real" } },
    output: { RowID: "integer", AttachedCode: "string", MainCode: "string", Rate: "real", Amount: "real" },
  },
  "transform-enrich-composite": {
    type: "transform.enrich_data", mode: "left", variant: "composite", engine: "TBGEnrichDataEngine",
    imports: { "composite-main.csv": { RowID: "integer", Code: "integer", Zone: "string" },
      "composite-ref.csv": { Code: "integer", Zone: "string", Name: "string" } },
    output: { RowID: "integer", Code: "integer", Zone: "string", RefName: "string" },
  },
  "transform-slidingwindow-diff": {
    type: "transform.sliding_window", mode: "lag", variant: "diff", engine: "TBGSlidingWindowEngine",
    imports: { "series.csv": { RowID: "integer", Value: "integer" } },
    output: { RowID: "integer", Value_H_1: "integer", Value: "integer", Diff: "integer" },
  },
  "transform-ungroupdata-null": {
    type: "transform.ungroup_data", mode: "shares", variant: "null-shares", engine: "TBGUngroupDataEngine",
    imports: { "null-totals.csv": { Group: "string", Total: "real" }, "edge-shares.csv": { Group: "string", Item: "string", Share: "real" } },
    output: { Group: "string", Total: "real", Total_Rounded: "real", Item: "string", OutputValue: "real" },
  },
  "imports-lgd-standalone": {
    type: "imports.lgd", mode: "native", engine: "TBGImportNative", strictTable: true,
    imports: { "source.lgd": {} },
    output: { Id: "integer", Text: "string", Amount: "real", Occurred: "datetime", Active: "boolean" },
  },
  "preprocessing-binning-count": {
    type: "preprocessing.binning", mode: "internal", engine: "TBGBinningEngine", strictTable: true,
    imports: { "values.csv": readings },
    output: { RowID: "integer", X: "real", X_BinsID: "string", X_Number: "integer", X_Label: "string", X_LowBound: "real",
      X_UppBound: "real", X_LowBoundIncl: "boolean", X_UppBoundIncl: "boolean", X_LowLimOpen: "boolean",
      X_UppLimOpen: "boolean", X_OutOfBins: "integer", Note: "string" },
    sideOutputs: [{ BinsID: "string", BoundsDataType: "integer", Number: "integer", LowBound: "real", UppBound: "real", Label: "string",
      LowBoundQuota: "real", UppBoundQuota: "real", BinQuota: "real", LowDev: "real", UppDev: "real", LowLimitOpen: "boolean", UppLimitOpen: "boolean" }],
  },
  "preprocessing-elimoutlier-mean": {
    type: "preprocessing.elim_outlier", mode: "edit", engine: "TBGElimOutlierEngine", strictTable: true,
    imports: { "readings.csv": readings }, output: readings, realTolerances: { X: 1e-10 },
    sideOutputs: [readings, readings],
  },
  "research-corranalysis-pairs": {
    type: "research.corr_analysis", mode: "pearson", engine: "TBGCorrAnalysisEngine", strictTable: true,
    imports: { "pairs.csv": { RowID: "integer", X: "real", Y: "real", Z: "real", W: "real" } },
    output: { ColSet1: "string", ColSet1_Label: "string", ColSet2: "string", ColSet2_Label: "string", Pirson: "real" },
    realTolerances: { Pirson: 1e-8 },
  },
}

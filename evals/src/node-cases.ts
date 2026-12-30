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

type Schema = Readonly<Record<string, string>>
export type NodeStage = {
  engine: string
  type: string
  mode: string
  vendor?: string
  aliases?: readonly string[]
  inputFile?: string
  fixtureFile?: string
}
export type StageLink = [from: string, to: string, kind?: "data" | "variables" | "tree" | "connection", output?: number, input?: number]
export const warehouseNodeCase = "imports-warehouse-schema"

type NativeInput = { file: string; fields?: Schema; nullMarker?: string }

export type NativeNodeCase = {
  stages: Record<string, NodeStage>
  links: StageLink[]
  acceptance: { from: string; to: string; unlinked?: true; types?: string[] }
  input?: NativeInput
  additionalInput?: NativeInput
  resultSource?: string
  exportFormat?: { delimiter: "," | ";"; nullMarker: string; exactBytes?: true; lf?: true }
  fields: Schema
  port?: number
  resultNullMarker?: string
  realTolerances?: Record<string, number>
}

const textImport = { engine: "TBGImportTextFile", type: "imports.text", mode: "delimited" }
const textExport = { engine: "TBGExportTextFile", type: "exports.text", mode: "delimited" }
const toColumns = { engine: "TBGVariablesToDataEngine", type: "variables.to_table", mode: "columns" }
const varCalc = { engine: "TBGCalcVariables", type: "variables.calculator", mode: "expression" }
const unionVarCalc = { ...varCalc, aliases: ["TBGVariablesCalcEngine"] }
const supernode = { engine: "TBGModelGenericComponentEngine", type: "control.supernode", mode: "tabular_boundary" }
const custom = "TBGCustomModelComponentEngine"
const lgdInput = { engine: "TBGImportNative", type: "imports.lgd", mode: "native" }
const codeAmount = { Code: "string", Amount: "real" }
const lgdRows = { Id: "integer", ...codeAmount }
const pages = { PageNo: "integer", Limit: "integer", Skip: "integer" }
const segments = { RowID: "integer", Segment: "string", Target: "string", Note: "string" }
const orders = { OrderID: "integer", Region: "string", Amount: "real", Paid: "boolean", Note: "string" }
const documents = { file: "documents.csv", fields: { RowID: "integer", Document: "string" } }

function table(input: NativeNodeCase["input"], target: NodeStage, fields: Schema,
  options: Pick<NativeNodeCase, "port" | "realTolerances" | "resultNullMarker"> = {}): NativeNodeCase {
  return {
    stages: { source: textImport, target, result: textExport },
    links: [["source", "target"], ["target", "result", undefined, options.port]],
    acceptance: { from: textImport.engine, to: textExport.engine }, input, fields, ...options,
  }
}

function variables(source: NodeStage, target: NodeStage | undefined, fields: Schema,
  input?: NativeNodeCase["input"], extraSources: Record<string, NodeStage> = {}): NativeNodeCase {
  return {
    stages: { source, ...extraSources, ...(target ? { target } : {}), columns: toColumns, result: textExport },
    links: [
      ...(target ? [["source", "target", input ? undefined : "variables"] satisfies StageLink] : []),
      ...Object.keys(extraSources).map((name, i): StageLink => [name, "target", "variables", 0, i + 1]),
      [target ? "target" : "source", "columns", "variables"], ["columns", "result"],
    ],
    acceptance: { from: source.engine, to: textExport.engine }, input, fields,
  }
}

function tree(target: NodeStage, fields: Schema): NativeNodeCase {
  return {
    stages: {
      source: textImport,
      tree: { engine: "TBGJSONToTreeEngine", type: "trees.from_json", mode: "auto_structure" },
      target, result: textExport,
    },
    links: [["source", "tree"], ["tree", "target", "tree"], ["target", "result"]],
    acceptance: { from: textImport.engine, to: textExport.engine,
      types: [textImport.engine, "JSONToTree", target.mode === "serialize" ? "TreeToJSON" : "TreeToData", textExport.engine] },
    input: documents, fields,
  }
}

const sorter = { engine: "TBGSortingEngine", type: "transform.sorting", mode: "keys" }
const calculator = { engine: "TBGCalcData", type: "transform.calculator", mode: "expression" }
const grouping = { engine: "TBGGroupDataEngine", type: "transform.group_data", mode: "aggregate" }
const join = { engine: "TBGJoinDataEngine", type: "transform.join_data", mode: "left" }
const measures = { Region: "string", Amount: "integer" }
const lines = { LineId: "integer", Qty: "integer", UnitPrice: "real", Discount: "real" }
const requests = { RequestID: "integer", Region: "string", Amount: "real", Note: "string" }
const missing = { RowID: "integer", Amount: "real", Count: "integer", Label: "string", Keep: "string" }
const sortFields = { RowID: "integer", Batch: "integer", Priority: "integer" }
const batchFields = { BatchID: "integer", Code: "string", Value: "real" }

function pipeline(input: NativeInput, stages: Record<string, NodeStage>, links: StageLink[], resultSource: string,
  fields: Schema, options: Pick<NativeNodeCase, "realTolerances" | "additionalInput" | "resultNullMarker"> &
    { types?: string[] } = {}): NativeNodeCase {
  const { types, ...read } = options
  return {
    stages: { source: textImport, ...(read.additionalInput ? { second: { ...textImport, inputFile: read.additionalInput.file } } : {}),
      ...stages, result: textExport },
    links: [...links, [resultSource, "result"]],
    acceptance: { from: textImport.engine, to: textExport.engine, ...(types ? { types } : {}) },
    input, resultSource, fields, ...read,
  }
}

function textRoundTrip(file: string, fields: Schema, format: NonNullable<NativeNodeCase["exportFormat"]>): NativeNodeCase {
  return {
    stages: { target: { ...textImport, vendor: "dd767700-1321-4c70-ab92-2acfc4db4492" },
      result: { ...textExport, vendor: "767b14f8-3852-4463-9ede-7345c4ddb183" } }, links: [["target", "result"]],
    acceptance: { from: textImport.engine, to: textExport.engine },
    input: { file, fields, nullMarker: "NULL" }, fields, exportFormat: format,
  }
}

export const nativeNodeCases: Record<string, NativeNodeCase> = {
  "variables-calculator-expr": variables(varCalc, undefined,
    { remainder: "integer", amount: "real", title: "string", below_limit: "boolean" }),
  "variables-replace-subset": variables(varCalc,
    { engine: custom, type: "variables.replace", mode: "exact", vendor: "f2c44372-4b7c-41ae-99f5-a3d52d418d90" },
    { Status: "string", Count: "integer", Enabled: "boolean", Empty: "string", Missing: "integer" }),
  "variables-from-table-row": variables(textImport,
    { engine: custom, type: "variables.from_table", mode: "aggregate", vendor: "c0c06e4e-da43-4f30-b2dd-d95ade0e5970" },
    { Region: "string", Enabled: "boolean", Units: "integer", Rate: "real" },
    { file: "source-rows.csv", fields: { RowID: "integer", Units: "integer", Rate: "real", Enabled: "boolean", Region: "string" } }),
  "variables-colunion-multi": variables({ ...unionVarCalc, fixtureFile: "union-left.csv" },
    { engine: custom, type: "variables.column_union", mode: "append_variables", vendor: "b4432322-a745-46b0-93cb-83ac194d8adb" },
    { a0: "integer", title: "string", empty: "string", a1: "integer", title_1: "string", ratio: "real",
      a2: "integer", zero: "integer", flag: "boolean", missing: "integer" }, undefined, {
      second: { ...unionVarCalc, fixtureFile: "union-right.csv" }, third: { ...unionVarCalc, fixtureFile: "union-third.csv" },
    }),
  "exports-lgd-roundtrip": {
    stages: { source: textImport, nativeExport: { engine: "TBGExportNative", type: "exports.lgd", mode: "native" },
      target: lgdInput, result: textExport },
    links: [["source", "nativeExport"], ["target", "result"]],
    acceptance: { from: textImport.engine, to: "TBGExportNative", unlinked: true },
    input: { file: "rows.csv", fields: lgdRows }, fields: lgdRows,
  },
  "imports-excel-sheet": {
    stages: { target: { engine: "TBGImportExcelFile", type: "imports.excel", mode: "xlsx" }, result: textExport },
    links: [["target", "result"]],
    acceptance: { from: "TBGImportExcelFile", to: textExport.engine },
    input: { file: "departments.xlsx" }, fields: { Id: "integer", Region: "string", Amount: "real" },
  },
  "programming-python-calc": table(
    { file: "items.csv", fields: { Id: "integer", Quantity: "integer", UnitCents: "integer", DiscountCents: "integer" } },
    { engine: "TBGPythonEngine", aliases: ["TBGPython"], type: "programming.python", mode: "script" },
    { Id: "integer", GrossCents: "integer", NetCents: "integer" }),
  "programming-javascript-calc": table(
    { file: "ledger.csv", fields: { Id: "integer", Account: "string", Delta: "integer" } },
    { engine: "TBGJavaScriptEngine", type: "programming.javascript", mode: "script" },
    { Id: "integer", Account: "string", Balance: "integer" }),
  "exports-excel-numeric": {
    stages: { source: textImport, target: { engine: "TBGSortingEngine", type: "transform.sorting", mode: "keys" },
      workbook: { engine: "TBGExportExcel", type: "exports.excel", mode: "xlsx" }, result: textExport },
    links: [["source", "target"], ["target", "workbook"], ["target", "result"]],
    acceptance: { from: textImport.engine, to: "TBGExportExcel" },
    input: { file: "amounts.csv", fields: codeAmount }, fields: codeAmount,
  },
  "control-supernode-vars": {
    stages: { target: { ...supernode, mode: "variable_boundary" }, result: textExport },
    links: [["target", "result"]],
    acceptance: { from: supernode.engine, to: textExport.engine,
      types: [supernode.engine, toColumns.engine, "TBGCalcData", textExport.engine] },
    fields: { Skip: "integer", Page: "integer", Limit: "integer" },
  },
  "control-loop-collect": {
    stages: { source: textImport, body: { ...supernode, type: "" },
      target: { engine: "TBGLoopComponent", type: "control.loop", mode: "group_rows" }, result: textExport },
    links: [["source", "body"], ["source", "target"], ["target", "result"]],
    acceptance: { from: textImport.engine, to: textExport.engine,
      types: [textImport.engine, supernode.engine, "TBGCalcData", "TBGLoopComponent", textExport.engine] },
    input: { file: "pages.csv", fields: pages }, fields: { ...pages, LastIndex: "integer" },
  },
  "imports-database-sqlite": {
    stages: { connection: { engine: "TBGReferenceNodeComponent", type: "", mode: "" },
      target: { engine: "TBGImport", type: "imports.database", mode: "sql" }, result: textExport },
    links: [["connection", "target", "connection"], ["target", "result"]],
    acceptance: { from: "TBGReferenceNodeComponent", to: textExport.engine },
    fields: { Amount: "real", Id: "integer", Label: "string" },
  },
  "preprocessing-smoothing-ma": table(
    { file: "windows.csv", fields: { Window: "integer", Position: "integer", X: "real" } },
    { engine: custom, type: "preprocessing.smoothing", mode: "wavelet", vendor: "73aad18e-9b22-4667-9feb-94ee1cae948e" },
    { Window: "integer", Position: "integer", X: "real", X_S: "real" }, { realTolerances: { X_S: 1e-8 } }),
  "preprocessing-coarseclasses-apply": table(
    { file: "holdout.csv", fields: segments }, { engine: "TBGCoarseClassesEngine", type: "preprocessing.coarse_classes", mode: "apply" },
    { RowID: "integer", Segment: "string", Segment_ClassNum: "integer", Segment_ClassMark: "string",
      Segment_ClassSignificant: "real", Target: "string", Note: "string" }, { realTolerances: { Segment_ClassSignificant: 1e-12 } }),
  "research-autocorrelation-lags": table(
    { file: "series.csv", fields: { RowID: "integer", X: "real" } },
    { engine: "TBGAutoCorrelationEngine", type: "research.auto_correlation", mode: "time_domain" },
    { Lag: "integer", X_ACF: "real", X_StdErr: "real", X_Significant: "boolean" },
    { realTolerances: { X_ACF: 1e-8, X_StdErr: 1e-8 } }),
  "research-quality-metrics": table(
    { file: "diagnostic.csv", fields: { Value: "integer", Note: "string" } },
    { engine: "TBGQualityEngine", type: "research.quality", mode: "profile" },
    { Col0: "integer", Col1: "string", Col2: "string", Col3: "string", Col4: "integer",
      Col5: "integer", Col6: "integer", Col7: "real", Col8: "variant", Col9: "real" },
    { port: 4, realTolerances: { Col7: 1e-9, Col8: 1e-9, Col9: 1e-9 } }),
  "trees-to-table-flat": tree({ engine: "TBGTreeToDataEngine", type: "trees.to_table", mode: "selected_nodes" },
    { id: "integer", active: "boolean", sku: "string", qty: "integer", price: "real", note: "string" }),
  "trees-to-json-compact": tree({ engine: "TBGTreeToJSONEngine", type: "trees.to_json", mode: "serialize" }, { JSON: "json" }),
  "control-condition-branch": {
    stages: { source: textImport, target: { engine: "TBGConditionComponent", type: "control.condition", mode: "variable_branch" },
      variables: { engine: "TBGModelVariablesComponentEngine", type: "variables.user", mode: "values",
        vendor: "af096bfc-0c02-4126-89f5-bc3a1b585321" },
      detailed: textExport, result: textExport },
    links: [["source", "target"], ["variables", "target", "variables"], ["target", "detailed"], ["target", "result", undefined, 1]],
    acceptance: { from: textImport.engine, to: textExport.engine, types: [textImport.engine, "Condition", textExport.engine] },
    input: { file: "orders.csv", fields: orders }, fields: orders, port: 1,
  },
  "datamining-linregression-fit": table(
    { file: "train.csv", fields: { X: "real", Y: "real" } },
    { engine: "TBGLinRegressionEngine", type: "datamining.lin_regression", mode: "enter" },
    { Name: "string", Y_coefficients: "real" }, { port: 1, realTolerances: { Y_coefficients: 1e-8 } }),
  "datamining-assnrules-basket": pipeline(
    { file: "transactions.csv", fields: { Transaction: "string", Item: "string" } },
    { target: { engine: "TBGAssnRulesEngine", type: "datamining.assn_rules", mode: "fp_growth" }, sorted: sorter },
    [["source", "target"], ["target", "sorted", "data", 1]], "sorted",
    { Item_0_A: "string", Item_0_C: "string", Support: "real", Confidence: "real", Lift: "real" },
    { realTolerances: { Support: 1e-8, Confidence: 1e-8, Lift: 1e-8 } }),
  "datamining-clustering-kmeans": pipeline(
    { file: "points.csv", fields: { RowID: "integer", X: "real", Y: "real" } },
    { target: { engine: "TBGClusterizationEngine", type: "datamining.clustering", mode: "k_means" },
      joined: { ...join, mode: "inner" }, label: calculator, sorted: sorter },
    [["source", "target"], ["target", "joined"], ["target", "joined", "data", 1, 1],
      ["joined", "label"], ["label", "sorted"]], "sorted",
    { RowID: "integer", ClusterLabel: "string", CenterX: "real", CenterY: "real", Distance: "real" },
    { types: [textImport.engine, "Cluster", join.engine, sorter.engine, textExport.engine],
      realTolerances: { CenterX: 1e-8, CenterY: 1e-8, Distance: 1e-8 } }),
  "datamining-logregression-fit": {
    ...table({ file: "train.csv", fields: { RowID: "integer", X: "real", Target: "string" } },
      { engine: "TBGLogRegressionEngine", type: "datamining.log_regression", mode: "enter",
        vendor: "b932b077-1ddb-4d8a-9f3a-514d72b9c094" },
      { RowID: "integer", Target_predicted: "string", PredictionProbability: "real" },
      { realTolerances: { PredictionProbability: 1e-8 } }),
    acceptance: { from: textImport.engine, to: textExport.engine, types: [textImport.engine, "LogRegression", textExport.engine] },
  },
  "research-factoranalysis-pca": pipeline(
    { file: "matrix.csv", fields: { X: "real", Y: "real" } },
    { target: { engine: "TBGFactorAnalysisEngine", type: "research.factor_analysis", mode: "pca_fixed" },
      squared: calculator, summed: grouping, shares: calculator },
    [["source", "target"], ["target", "squared", "data", 1], ["squared", "summed"], ["summed", "shares"]], "shares",
    { Eigenvalue1: "real", Eigenvalue2: "real", ExplainedVariance1: "real", ExplainedVariance2: "real" },
    { types: [textImport.engine, "TBGFactorAnalysisEngine", grouping.engine, textExport.engine],
      realTolerances: { Eigenvalue1: 1e-8, Eigenvalue2: 1e-8, ExplainedVariance1: 1e-8, ExplainedVariance2: 1e-8 } }),
  "research-duplicates-detect": pipeline(
    { file: "reports.csv", fields: { RowId: "integer", ItemKey: "string", Status: "string", Note: "string" } },
    { target: { engine: "TBGDuplicatesEngine", type: "research.duplicates", mode: "mark" }, sorted: sorter },
    [["source", "target"], ["target", "sorted"]], "sorted",
    { Duplicate: "boolean", DuplicateGroup: "integer", Contradiction: "boolean", ContradictionGroup: "integer",
      RowId: "integer", ItemKey: "string", Status: "string", Note: "string" }, { resultNullMarker: "NULL" }),
  "transform-calculator-formula": table({ file: "lines.csv", fields: lines }, calculator,
    { ...lines, NetAmount: "real" }, { realTolerances: { NetAmount: 1e-10 } }),
  "transform-grouping-agg": table({ file: "amounts.csv", fields: measures, nullMarker: "NULL" }, grouping,
    { Region: "string", RowCount: "integer", Total: "real", MinAmount: "integer", MaxAmount: "integer", MeanAmount: "real" },
    { resultNullMarker: "NULL", realTolerances: { Total: 1e-10, MeanAmount: 1e-10 } }),
  "transform-join-left": pipeline(
    { file: "left.csv", fields: { LeftId: "integer", LKey: "string", LeftValue: "string" }, nullMarker: "NULL" },
    { target: join, sorted: sorter }, [["source", "target"], ["second", "target", "data", 0, 1], ["target", "sorted"]], "sorted",
    { LeftId: "integer", LKey: "string", LeftValue: "string", RightId: "integer", RightValue: "string" },
    { resultNullMarker: "NULL", additionalInput: { file: "right.csv",
      fields: { RightId: "integer", RKey: "string", RightValue: "string" }, nullMarker: "NULL" } }),
  "preprocessing-missingvalues-impute": table(
    { file: "measurements.csv", fields: missing }, { engine: "TBGDataRecoveryEngine", type: "preprocessing.data_recovery", mode: "impute" },
    missing),
  "transform-datetime-parts": pipeline(
    { file: "intervals.csv", fields: { EventID: "integer", StartAt: "datetime", EndAt: "datetime" } },
    { target: { engine: "TBGDateReformEngine", type: "transform.date_time", mode: "calendar",
      vendor: "d21f2169-20c2-4ca3-85e3-5279e52aeebc",
      aliases: ["component.transform.DateTimeReform"] }, delta: calculator },
    [["source", "target"], ["target", "delta"]], "delta",
    { EventID: "integer", StartDay: "datetime", EndDay: "datetime", Year: "integer", Month: "integer",
      Day: "integer", Hour: "integer", DayDelta: "integer" },
    { types: [textImport.engine, "DateTimeReform", calculator.engine, textExport.engine] }),
  "transform-rowfilter-range": table(
    { file: "requests.csv", fields: requests }, { engine: "TBGFilterDataEngine", type: "transform.filter_data", mode: "conditions" },
    requests),
  "transform-union-stack": pipeline(
    { file: "main.csv", fields: batchFields }, { target: { engine: "TBGUnionDataEngine", type: "transform.union_data", mode: "append_all" } },
    [["source", "target"], ["second", "target", "data", 0, 1]], "target", batchFields,
    { additionalInput: { file: "append.csv", fields: { Value: "real", Code: "string", BatchID: "integer" } } }),
  "transform-collapse-metrics": table(
    { file: "metric-readings.csv", fields: { RowID: "integer", Count: "integer", Drift: "real", Faults: "integer" } },
    { engine: "TBGColumnFlippingEngine", type: "transform.collapse_columns", mode: "unpivot" },
    { RowID: "integer", Metric: "string", Reading: "variant", Kind: "integer" },
    { realTolerances: { Reading: 0 } }),
  "transform-fieldparams-cast": table(
    { file: "field-parameters.csv", fields: { id: "integer", internal_note: "string", station_code: "string", measured_units: "real" } },
    { engine: "TBGReformColumnsEngine", type: "transform.reform_columns", mode: "scalar" },
    { Station: "string", Units: "integer", RowID: "integer" }),
  "transform-replacement-map": {
    ...table({ file: "replacement-source.csv", fields: { RowID: "integer", Code: "string", Region: "string" } },
      { engine: "TBGReplaceEngine", type: "transform.replace_columns", mode: "exact", aliases: ["component.transform.Replace"] },
      { RowID: "integer", Code: "string", Code_Replaced: "boolean", Region: "string" }),
    acceptance: { from: textImport.engine, to: textExport.engine, types: [textImport.engine, "Replace", textExport.engine] },
  },
  "transform-sorting-multi": table({ file: "sort-readings.csv", fields: sortFields }, sorter, sortFields),
  "imports-text-delimited": textRoundTrip("receipts.csv",
    { Code: "string", Description: "string", Units: "integer", Price: "real" },
    { delimiter: ",", nullMarker: "NULL", exactBytes: true }),
  "exports-text-formatted": textRoundTrip("dispatch.csv",
    { Parcel: "string", Note: "string", Quantity: "integer" },
    { delimiter: ";", nullMarker: "?", exactBytes: true, lf: true }),
  "integration-restrequest-local": {
    stages: {
      target: { engine: "TBGRestRequestEngine", type: "integration.rest_request", mode: "request",
        aliases: ["component.integration.RestRequest"] },
      connection: { engine: "TBGReferenceNodeComponent", type: "", mode: "" }, result: textExport,
    },
    links: [["connection", "target", "connection"], ["target", "result"]],
    acceptance: { from: "component.integration.RestRequest", to: textExport.engine,
      types: ["component.integration.RestRequest", textExport.engine] },
    fields: { RequestID: "integer", Response: "string" }, exportFormat: { delimiter: ",", nullMarker: "?", exactBytes: true },
  },
}

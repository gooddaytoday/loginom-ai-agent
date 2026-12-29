import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { unzip } from "../src/artifact"
import { compareCsv, parseCsv } from "../src/oracle"
import { evalsRoot } from "../src/config"
import { nodeCaseChecks, validateNodeAttempt } from "../src/node-evals"
import { loadTasks } from "../src/task"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const cases = [
  "col-union-positional", "enrich-data-left", "sliding-window-lag", "variables-to-table-columns",
  "variables-calculator-expr", "variables-colunion-multi", "variables-from-table-row", "variables-replace-subset",
  "exports-lgd-roundtrip", "imports-excel-sheet", "programming-python-calc", "programming-javascript-calc",
  "control-loop-collect", "control-supernode-vars", "exports-excel-numeric", "imports-database-sqlite",
  "preprocessing-coarseclasses-apply", "preprocessing-smoothing-ma", "research-autocorrelation-lags", "research-quality-metrics",
  "control-condition-branch", "datamining-linregression-fit", "trees-to-json-compact", "trees-to-table-flat",
]

test("loads all 24 audited tasks with their code-only checks and materialized oracles", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of cases) {
    expect(tasks.find(task => task.id === id)?.oracle).toBe("oracle.csv")
    expect(nodeCaseChecks(id)).toEqual(["graph", "result"])
  }
})

test.each(cases)("%s rejects a CSV without a native package", async id => {
  const dir = await mkdtemp(path.join(tmpdir(), "node-wave-"))
  try {
    await attemptMetadata(dir, id)
    const task = path.join(tasksDir, id)
    await Bun.write(path.join(dir, "artifact/results/copy.result.csv"), Bun.file(path.join(task, "oracle.csv")))
    expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: ["missing artifact/package.lgp"] })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function attemptMetadata(dir: string, id: string) {
  await Bun.write(path.join(dir, "result.json"), JSON.stringify({
    task_id: id, attempt: 1, status: "completed", session_id: "offline", package_path: "/user/fixture.lgp",
    judge_status: "skipped", pass: null, score: null, environment_cleanup: { status: "confirmed" },
  }))
  await Bun.write(path.join(dir, "cleanup.json"), JSON.stringify({
    result: { status: "confirmed" }, processes: { status: "confirmed" },
    stages: ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" })),
  }))
}

const resultPath = "/user/fixture.result.csv"
const packagePath = "/user/fixture.lgp"
const csvSettings = 'CodePage="65001" DelimiterChar="," DecimalSeparator="." ValueNull="?"'
const sourceName = "/user/delivered-series.csv"
const identity = (id: string) => ({ document_id: "document", workflow_id: "workflow", node_id: id })
const digest = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

function toolEvent(index: number, tool: string, input: object, output: object) {
  return JSON.stringify({
    type: "tool_use", sessionID: "offline",
    part: { type: "tool", id: String(index), tool: `loginom_dock_${tool}`,
      state: { status: "completed", input, output: JSON.stringify(output), time: { start: 2 * index, end: 2 * index + 1 } } },
  })
}

function execution(index: number, id: string, type: string, mode: string, readback: object, options: {
  inputs?: { source: ReturnType<typeof identity>; output: number; input: number }[]
  parameters?: object
  output?: object
  port?: number
} = {}) {
  const operation_id = `operation-${id}`, execution_id = `execution-${id}`
  const node = identity(id)
  return toolEvent(index, "node_apply", {
    operation_id, document_id: node.document_id, workflow_ref: { workflow_id: node.workflow_id },
    target: { kind: "new", type }, finish: "execute", mode, read: { ports: options.port === undefined ? [] : [options.port] },
    inputs: options.inputs ?? [], parameters: options.parameters ?? {},
  }, {
    operation_id, status: "SUCCEEDED", state: "settled", cleanup_complete: true, node,
    configuration: { status: "applied", readback: { node,
      scope: "observed_before_verified_finish", values_are: "observed_ui_values", ...readback } },
    execution: { status: "completed", execution_id }, output: { status: "complete", execution_id, ...options.output },
  })
}

function packageNode(id: string, type: string, inputs: string[], outputs: string[], settings = "", children = "") {
  const ports = (names: string[]) => names.map((name, i) => `<Item Name="${name}" Guid="${id}-${i}"/>`).join("")
  return `<Item Guid="${id}"><InputPorts>${ports(inputs)}</InputPorts><OutputPorts>${ports(outputs)}</OutputPorts>
    <Component><Engine xsi:type="${type}" ${settings}>${children}</Engine></Component></Item>`
}

function packageLink(from: string, to: string, port = 0) {
  return `<Item><SourcePort NodeGuid="${from}" PortGuid="${from}-${port}"/><TargetPort NodeGuid="${to}" PortGuid="${to}-0"/></Item>`
}

async function nativeFixture(dir: string, options: {
  case: "research-autocorrelation-lags" | "datamining-linregression-fit" | "imports-excel-sheet"
  xmlSettingsOverride?: string
  xmlPortOverride?: number
  readPortOverride?: number
  sourceHashOverride?: string
  orderOverride?: true
  readOverride?: object
  wrongBytes?: true
  duplicateLink?: true
}) {
  const id = options.case
  const regression = id === "datamining-linregression-fit", excel = id === "imports-excel-sheet"
  const port = regression ? 1 : 0
  const sourceFile = regression ? "train.csv" : excel ? "departments.xlsx" : "series.csv"
  const sourcePath = excel ? "/user/delivered-departments.xlsx" : regression ? "/user/delivered-train.csv" : sourceName
  const task = path.join(tasksDir, id), artifact = path.join(dir, "artifact")
  const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
  const csv = parseCsv(oracle, ",")
  if ("error" in csv) throw Error(csv.error)
  const [header, ...rows] = csv.rows
  const types = regression ? ["string", "real"] : excel ? ["integer", "string", "real"] : ["integer", "real", "real", "boolean"]
  const schema = header!.map((name, i) => ({ name, index: i, label: name, type: types[i] }))
  const sample = rows.map(row => row.map((text, i) => ({
    type: types[i], is_null: text === "?", value: text === "?" ? null :
      types[i] === "string" ? text : types[i] === "boolean" ? text === "true" : Number(text),
  })))
  const readPort = { port: options.readPortOverride ?? port, port_guid: `target-${options.readPortOverride ?? port}`,
    execution_id: "execution-target", fresh: true, precision: { numbers_verified: true, limitations: [] },
    schema: options.orderOverride ? [...schema].reverse() : schema, sample_complete: true, sample_rows: sample.length,
    row_count: sample.length, sample, ...options.readOverride }
  const cols = regression ? '<Item Name="X" DataType="dtFloat" UsageType="utActive"/><Item Name="Y" DataType="dtFloat" UsageType="utActive"/>'
    : '<Item Name="RowID" DataType="dtInteger" UsageType="utActive"/><Item Name="X" DataType="dtFloat" UsageType="utActive"/>'
  const source = packageNode("input", "TBGImportTextFile", [], ["DataSet"],
    `FileName="${sourcePath}" ${csvSettings}`, `<ColumnDefs>${cols}</ColumnDefs>`)
  const target = excel ? packageNode("target", "TBGImportExcelFile", [], ["DataSet"], `FileName="${sourcePath}" SheetName="Sales 2026"`)
    : packageNode("target", regression ? "TBGLinRegressionEngine" : "TBGAutoCorrelationEngine", ["DataSource"],
      regression ? ["DataSource", "Coefficients"] : ["DataSource"],
      options.xmlSettingsOverride ?? (regression ? "" : 'LagCount="8" DomainCalc="dcTime"'))
  const exporter = packageNode("export", "TBGExportTextFile", ["DataSource"], [],
    `FileName="${resultPath}" CaptionType="ctUseColumnNames" ${csvSettings}`)
  const resultLink = packageLink("target", "export", options.xmlPortOverride ?? port)
  const xml = `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
    <Nodes>${excel ? "" : source}${target}${exporter}</Nodes>
    <Links>${excel ? "" : packageLink("input", "target")}${resultLink}${options.duplicateLink ? resultLink : ""}</Links>
    </WorkFlow></Unit>`
  await attemptMetadata(dir, id)
  await mkdir(artifact, { recursive: true })
  const zip = Bun.spawnSync(["python3", "-B", "-c",
    "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as package: package.writestr('Unit_0/Unit.xml', sys.argv[2])",
    path.join(artifact, "package.lgp"), xml])
  if (zip.exitCode !== 0 || !await unzip(path.join(artifact, "package.lgp"), path.join(artifact, "unpacked")))
    throw Error(zip.stderr.toString())
  const bytes = await Bun.file(path.join(task, "inputs", sourceFile)).bytes()
  const delivery = toolEvent(1, "artifact_deliver", { operation_id: "delivery", artifact_id: "input-file" },
    { operation_id: "delivery", state: "settled", outcome: {
      status: "SUCCEEDED", destination: sourcePath, upload_operation_id: "upload", upload_completion_verified: true,
      cleanup_complete: true, bytes: bytes.length, sha256: options.sourceHashOverride ?? digest(bytes),
    } })
  const provided = { source: { kind: "verified_delivery", upload_operation_id: "upload", artifact_id: "input-file" } }
  const importer = execution(2, "input", "imports.text", "delimited",
    { kind: "text_import", source: { source_path: sourcePath, first_line_as_title: true }, format: { delimiter: "," } }, { parameters: provided })
  const config = excel ? { kind: "excel_import", source: {
    source_path: sourcePath, header_rows: 1, whole_sheet: true, sheet_method: "По имени", sheet: "Sales 2026",
  } } : regression ? {
    kind: "lin_regression", mode: "enter", target_field: "Y", input_fields: ["X"], normalization: "none", intercept: true,
    training: { status: "trained", node: identity("target"), execution_id: "training", source: [{ node: identity("input"), input: 0, output: 0 }] },
  } : { kind: "auto_correlation", output_port: 0, field: "X", domain: "time", lag_count: 8, pacf: false }
  const apply = execution(3, "target", excel ? "imports.excel" : regression ? "datamining.lin_regression" : "research.auto_correlation",
    excel ? "xlsx" : regression ? "enter" : "time_domain", config, {
      port, output: { ports: [readPort] }, ...(excel ? { parameters: provided } :
        { inputs: [{ source: identity("input"), output: 0, input: 0 }] }),
    })
  const exported = execution(4, "export", "exports.text", "delimited", { kind: "text_export", destination: resultPath },
    { inputs: [{ source: identity("target"), output: port, input: 0 }], output: { file_artifacts: [{
      destination: resultPath, execution_id: "execution-export", freshness_basis: "native_absence_check_and_completed_execution",
      bytes: new TextEncoder().encode(oracle).length, sha256: digest(oracle),
    }] } })
  await Bun.write(path.join(dir, "events.jsonl"), [delivery, ...excel ? [] : [importer], apply, exported].join("\n"))
  await Bun.write(path.join(artifact, "results", path.basename(resultPath)), options.wrongBytes ? oracle.replace("Lag", "Bad") : oracle)
  return validateNodeAttempt(task, dir, packagePath)
}

test.each(["research-autocorrelation-lags", "datamining-linregression-fit", "imports-excel-sheet"] as const)(
  "%s accepts a verified native read and its matching export", async id => {
    const dir = await mkdtemp(path.join(tmpdir(), "node-wave-native-"))
    try { expect(await nativeFixture(dir, { case: id })).toEqual({ errors: [], failures: [] }) }
    finally { await rm(dir, { recursive: true, force: true }) }
  },
)

test.each([
  [{ case: "research-autocorrelation-lags", xmlSettingsOverride: 'LagCount="7" DomainCalc="dcTime"' }, "case settings"],
  [{ case: "research-autocorrelation-lags", sourceHashOverride: "0".repeat(64) }, "file delivery"],
  [{ case: "research-autocorrelation-lags", wrongBytes: true }, "matching fresh CSV"],
  [{ case: "research-autocorrelation-lags", duplicateLink: true }, "port links"],
  [{ case: "research-autocorrelation-lags", orderOverride: true }, "ordered native read"],
  [{ case: "research-autocorrelation-lags", readOverride: { execution_id: "old-execution" } }, "ordered native read"],
  [{ case: "datamining-linregression-fit", xmlPortOverride: 0 }, "port links"],
  [{ case: "datamining-linregression-fit", readPortOverride: 0 }, "ordered native read"],
] as const)("rejects an incorrect native attempt (%j)", async (options, reason) => {
  const dir = await mkdtemp(path.join(tmpdir(), "node-wave-native-"))
  try {
    const result = await nativeFixture(dir, options)
    expect(result.errors).toEqual([])
    expect(result.failures.join("\n")).toContain(reason)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("compact tree JSON preserves Int64 and key order while accepting equivalent escapes", () => {
  const raw = 'JSON\n"{""id"":9007199254741017,""name"":""Я""}"\n'
  const contract = { columns: { JSON: "json" }, delimiter: ",", ordered: true } as const
  expect(compareCsv(raw, raw.replace("Я", "\\u042f"), 0, contract).passed).toBe(true)
  expect(compareCsv(raw, raw.replace("9007199254741017", "9007199254741016"), 0, contract).passed).toBe(false)
  expect(compareCsv(raw, raw.replace(',""name', ', ""name'), 0, contract).passed).toBe(false)
  expect(compareCsv(raw, 'JSON\n"{""name"":""Я"",""id"":9007199254741017}"\n', 0, contract).passed).toBe(false)
})

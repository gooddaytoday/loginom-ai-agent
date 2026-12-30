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
const identity = (id: string) => ({ document_id: "document", workflow_id: "workflow", node_id: id })
const digest = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

function toolEvent(index: number, tool: string, input: object, output: object | string) {
  return JSON.stringify({
    type: "tool_use", sessionID: "offline", timestamp: 2 * index + 1,
    part: { type: "tool", id: String(index), tool: `loginom_dock_${tool}`,
      state: { status: "completed", input, output: typeof output === "string" ? output : JSON.stringify(output),
        time: { start: 2 * index, end: 2 * index + 1 } } },
  })
}

function execution(index: number, id: string, type: string, mode: string, readback: object, options: {
  inputs?: { source: ReturnType<typeof identity>; output: number; input: number }[]
  variableInputs?: { source: ReturnType<typeof identity>; output: number; input: number }[]
  parameters?: object
  output?: object
  port?: number
  readVariables?: true
  existing?: true
} = {}) {
  const run = options.existing ? `${id}-updated` : id
  const operation_id = `operation-${run}`, execution_id = `execution-${run}`
  const node = identity(id)
  return toolEvent(index, "node_apply", {
    operation_id, document_id: node.document_id, workflow_ref: { workflow_id: node.workflow_id },
    target: options.existing ? { kind: "existing", ref: node, type } : { kind: "new", type }, finish: "execute", mode,
    read: { ports: options.port === undefined ? [] : [options.port], ...(options.readVariables && { variable_ports: [0] }) },
    ...(options.variableInputs && { variable_inputs: options.variableInputs }),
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

function packageLink(from: string, to: string, port = 0, targetPort = 0) {
  return `<Item><SourcePort NodeGuid="${from}" PortGuid="${from}-${port}"/><TargetPort NodeGuid="${to}" PortGuid="${to}-${targetPort}"/></Item>`
}

async function writeNativePackage(artifact: string, xml: string) {
  await mkdir(artifact, { recursive: true })
  const file = path.join(artifact, "package.lgp")
  const zip = Bun.spawnSync(["python3", "-B", "-c",
    "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as package: package.writestr('Unit_0/Unit.xml', sys.argv[2])",
    file, xml])
  if (zip.exitCode !== 0 || !await unzip(file, path.join(artifact, "unpacked"))) throw Error(zip.stderr.toString())
}

test.each(["control-supernode-vars", "control-loop-collect"])("%s accepts saved model boundary ports", async id => {
  const dir = await mkdtemp(path.join(tmpdir(), "node-wave-model-"))
  try {
    const variables = id === "control-supernode-vars"
    const input = variables ? "Params" : "DataSource"
    const expression = variables ? 'Name="Skip" Expression="Var.Page*Var.Limit"' : 'Name="LastIndex" Expression="Skip+Limit-1"'
    const boundary = (type: string, direction: string, name: string, guid: string) =>
      `<Item Guid="${type}"><${direction}Ports><Item Name="${name}" Guid="${guid}"/></${direction}Ports>
        <Component xsi:type="${type}"/></Item>`
    const from = "TBGModelInputComponent", to = "TBGModelOutputComponent"
    const model = `<ModelUnit><WorkFlow><Nodes>
        ${variables ? packageNode("columns", "TBGVariablesToDataEngine", ["Variables"], ["DataSource"], 'ResultTableKind="vdtrColumns"') : ""}
        ${packageNode("calc", "TBGCalcData", variables ? ["DataSource", "Variables"] : ["DataSource"], ["DataSource"], "",
          `<Expressions><Item ${expression} DataType="dtInteger"/></Expressions>`)}
      </Nodes><Links>${variables ? packageLink("columns", "calc") : ""}</Links>
      <ServiceNodes>${boundary(from, "Output", input, "body-in")}${boundary(to, "Input", "Answers", "body-out")}</ServiceNodes>
      <ServiceLinks>
        ${packageLink(from, "calc", 0, variables ? 1 : 0).replace(`${from}-0`, "body-in")}
        ${variables ? packageLink(from, "columns").replace(`${from}-0`, "body-in") : ""}
        ${packageLink("calc", to).replace(`${to}-0`, "body-out")}
      </ServiceLinks></WorkFlow></ModelUnit>`
    const body = `<Item Guid="body"><InputPorts><Item Name="${input}" Guid="body-in"/></InputPorts>
      <OutputPorts><Item Name="Answers" Guid="body-out"/></OutputPorts>
      <Component><Engine xsi:type="TBGModelGenericComponentEngine">${model}</Engine></Component></Item>`
    const loop = `<Item Guid="loop"><InputPorts><Item Name="DataSource" Guid="loop-0"/></InputPorts>
      <OutputPorts><Item Name="DataSource" Guid="loop-0"/></OutputPorts>
      <Component xsi:type="TBGLoopComponent" ReferencedVendorGuid="vendor" BaseNodeGuid="body"
        LoopKind="lkGroupProcessing" GroupDataSourceSocketGuid="body-in"/></Item>`
    const exporter = packageNode("export", "TBGExportTextFile", ["DataSource"], [])
    const source = packageNode("source", "TBGImportTextFile", [], ["DataSource"], 'FileName="/user/pages.csv"')
    await attemptMetadata(dir, id)
    await writeNativePackage(path.join(dir, "artifact"), `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <WorkFlow><Nodes>${body}${variables ? "" : source + loop}${exporter}</Nodes>
        <Links>${variables ? packageLink("body", "export").replace("body-0", "body-out") :
          packageLink("source", "body").replace("body-0", "body-in") + packageLink("source", "loop") + packageLink("loop", "export")}</Links>
      </WorkFlow></Unit>`)
    // Missing execution evidence is checked only after the saved graph passes.
    const firstStage = variables ? "target (control.supernode)" : "source (imports.text)"
    expect(await validateNodeAttempt(path.join(tasksDir, id), dir)).toEqual({
      errors: [], failures: [`events: completed native ${firstStage} execution and settings required`],
    })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test.each(["TBGCalcVariables", "TBGVariablesCalcEngine"])(
  "variables-colunion-multi accepts %s stages without FileName", async engine => {
    const id = "variables-colunion-multi"
    const task = path.join(tasksDir, id)
    const dir = await mkdtemp(path.join(tmpdir(), "node-variables-union-"))
    try {
      const artifact = path.join(dir, "artifact")
      const roles = ["source", "second", "third"]
      const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", string: "dtString", boolean: "dtBoolean" }
      const cell = (type: string, value: string) => ({
        type, is_null: value === "?", value: value === "?" ? null :
          type === "string" ? value : type === "boolean" ? value === "True" : Number(value),
      })
      const variableOutput = (id: string, execution: string, fields: { name: string; type: string; value: string; label: string }[]) => ({
        variable_ports: [{ port: 0, port_guid: `${id}-0`, kind: "variables", source: "execution",
          execution_id: `execution-${execution}`, fresh: true, complete: true, count: fields.length,
          completeness: { loaded: true, count: fields.length, store_count: fields.length, unique_ids: fields.length },
          variables: fields.map(({ name, type, value, label }, index) => ({ id: index, index, name, type, label, cell: cell(type, value) })),
        }],
      })
      const nodes: string[] = [], events: string[] = []
      const fields = []
      for (const [i, file] of ["union-left.csv", "union-right.csv", "union-third.csv"].entries()) {
        const role = roles[i]!
        const fixture = parseCsv(await Bun.file(path.join(task, "inputs", file)).text(), ",")
        if ("error" in fixture) throw Error(fixture.error)
        const items = fixture.rows.slice(1).map(([name = "", type = "", value = ""]) => ({ name, label: name, type, value }))
        fields.push(...items)
        const expressions = items.map(({ name, type, value }, index) => ({
          index, name, label: name, type, formula: value === "?" ? "NULL" : type === "string" ? JSON.stringify(value) : value,
          intermediate: false,
        }))
        nodes.push(packageNode(role, engine, [], ["Variables"], "",
          `<Expressions>${expressions.map(({ name, type, formula }) =>
            `<Item Name="${name}" DataType="${xmlTypes[type]}" Expression="${formula.replaceAll('"', "&quot;")}"/>`).join("")}</Expressions>`))
        events.push(execution(i + 1, role, "variables.calculator", "expression", {
          kind: "variables_calculator", syntax_validation: "accepted_by_loginom_next", expressions,
        }, { readVariables: true, output: variableOutput(role, role, items) }))
      }

      const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
      const parsed = parseCsv(oracle, ",")
      if ("error" in parsed) throw Error(parsed.error)
      const unionFields = fields.map((field, i) => ({ ...field, name: parsed.rows[0]![i]! }))
      const variableInputs = roles.map((role, input) => ({ source: identity(role), input, output: 0 }))
      const observedInputs = variableInputs.map((link, i) => ({
        ...link, kind: "variables", source_port_guid: `${roles[i]}-0`, target_port_guid: `union-${i}`,
      }))
      for (const count of [2, 3]) {
        const updated = count === 3
        events.push(execution(count + 2, "union", "variables.column_union", "append_variables", {
          scope: "observed_after_verified_finish", kind: "variables_column_union", mapping: "automatic", input_count: count,
          inputs: observedInputs.slice(0, count),
        }, { ...(updated && { existing: true }), readVariables: true, variableInputs: variableInputs.slice(0, count),
          output: variableOutput("union", updated ? "union-updated" : "union", updated ? unionFields : unionFields.slice(0, 6)),
        }))
      }
      const schema = unionFields.map(({ name, type }, index) => ({ name, type, index }))
      events.push(execution(6, "columns", "variables.to_table", "columns", {
        kind: "variables_to_table", variable_input: {
          kind: "variables", source: identity("union"), output: 0, input: 0, source_port_guid: "union-0", target_port_guid: "columns-0",
        },
      }, { variableInputs: [{ source: identity("union"), output: 0, input: 0 }], port: 0, output: { ports: [{
        port: 0, port_guid: "columns-0", execution_id: "execution-columns", fresh: true, precision: { numbers_verified: true },
        schema, sample_complete: true, row_count: 1, sample_rows: 1, sample: [unionFields.map(({ type, value }) => cell(type, value))],
      }] } }))
      events.push(execution(7, "export", "exports.text", "delimited", { kind: "text_export", destination: resultPath }, {
        inputs: [{ source: identity("columns"), input: 0, output: 0 }], output: { file_artifacts: [{
          destination: resultPath, execution_id: "execution-export", freshness_basis: "native_absence_check_and_completed_execution",
          bytes: new TextEncoder().encode(oracle).length, sha256: digest(oracle),
        }] },
      }))
      nodes.push(
        packageNode("union", "TBGCustomModelComponentEngine", ["Variables", "Variables_1", "Variables_2"], ["Variables"])
          .replace('Guid="union"', 'Guid="union" VendorGuid="b4432322-a745-46b0-93cb-83ac194d8adb"'),
        packageNode("columns", "TBGVariablesToDataEngine", ["Variables"], ["DataSource"], 'ResultTableKind="vdtrColumns"'),
        packageNode("export", "TBGExportTextFile", ["DataSource"], [], `FileName="${resultPath}" CaptionType="ctUseColumnNames" ${csvSettings}`),
      )
      const links = [...roles.map((role, i) => packageLink(role, "union", 0, i)), packageLink("union", "columns"), packageLink("columns", "export")]
      await attemptMetadata(dir, id)
      await writeNativePackage(artifact, `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
        <Nodes>${nodes.join("")}</Nodes><Links>${links.join("")}</Links>
        </WorkFlow></Unit>`)
      await Bun.write(path.join(dir, "events.jsonl"), events.join("\n"))
      await Bun.write(path.join(artifact, "results", path.basename(resultPath)), oracle)
      expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: [] })
    } finally { await rm(dir, { recursive: true, force: true }) }
  },
)

async function nativeFixture(dir: string, options: {
  case: "research-autocorrelation-lags" | "datamining-linregression-fit" | "imports-excel-sheet" | "transform-calculator-formula"
  savedXml?: (xml: string) => string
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
  const calculator = id === "transform-calculator-formula"
  const sourceFile = regression ? "train.csv" : excel ? "departments.xlsx" : calculator ? "lines.csv" : "series.csv"
  const sourcePath = `/user/delivered-${sourceFile}`
  const task = path.join(tasksDir, id), artifact = path.join(dir, "artifact")
  const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
  const csv = parseCsv(oracle, ",")
  if ("error" in csv) throw Error(csv.error)
  const [header, ...rows] = csv.rows
  const typesByCase = {
    "datamining-linregression-fit": ["string", "real"],
    "imports-excel-sheet": ["integer", "string", "real"],
    "transform-calculator-formula": ["integer", "integer", "real", "real", "real"],
    "research-autocorrelation-lags": ["integer", "real", "real", "boolean"],
  }
  const types = typesByCase[id]
  const schema = header!.map((name, i) => ({ name, index: i, label: name, type: types[i] }))
  const sample = rows.map(row => row.map((text, i) => ({
    type: types[i], is_null: text === "?", value: text === "?" ? null :
      types[i] === "string" ? text : types[i] === "boolean" ? text === "true" : Number(text),
  })))
  const readPort = { port: options.readPortOverride ?? port, port_guid: `target-${options.readPortOverride ?? port}`,
    execution_id: "execution-target", fresh: true, precision: { numbers_verified: true, limitations: [] },
    schema: options.orderOverride ? [...schema].reverse() : schema, sample_complete: true, sample_rows: sample.length,
    row_count: sample.length, sample, ...options.readOverride }
  const cols = calculator ? schema.slice(0, -1).map(field =>
    `<Item Name="${field.name}" DataType="${field.type === "integer" ? "dtInteger" : "dtFloat"}" UsageType="utActive"/>`).join("")
    : regression ? '<Item Name="X" DataType="dtFloat" UsageType="utActive"/><Item Name="Y" DataType="dtFloat" UsageType="utActive"/>'
    : '<Item Name="RowID" DataType="dtInteger" UsageType="utActive"/><Item Name="X" DataType="dtFloat" UsageType="utActive"/>'
  const source = packageNode("input", "TBGImportTextFile", [], ["DataSet"],
    `FileName="${sourcePath}" ${csvSettings}`, `<ColumnDefs>${cols}</ColumnDefs>`)
  const formula = "Qty * UnitPrice - Discount"
  const target = calculator ? packageNode("target", "TBGCalcData", ["DataSource"], ["DataSource"], "",
    `<Expressions><Item Name="NetAmount" DataType="dtFloat" Expression="${formula}"/></Expressions>`)
    : excel ? packageNode("target", "TBGImportExcelFile", [], ["DataSet"], `FileName="${sourcePath}" SheetName="Sales 2026"`)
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
  await writeNativePackage(artifact, options.savedXml?.(xml) ?? xml)
  const bytes = await Bun.file(path.join(task, "inputs", sourceFile)).bytes()
  const delivery = toolEvent(1, "artifact_deliver", { operation_id: "delivery", artifact_id: "input-file" },
    { operation_id: "delivery", state: "settled", outcome: {
      status: "SUCCEEDED", destination: sourcePath, upload_operation_id: "upload", upload_completion_verified: true,
      cleanup_complete: true, bytes: bytes.length, sha256: options.sourceHashOverride ?? digest(bytes),
    } })
  const provided = { source: { kind: "verified_delivery", upload_operation_id: "upload", artifact_id: "input-file" } }
  const importer = execution(2, "input", "imports.text", "delimited",
    { kind: "text_import", source: { source_path: sourcePath, first_line_as_title: true }, format: { delimiter: "," } }, { parameters: provided })
  const config = calculator ? {
    kind: "calculator", expressions: [{ name: "NetAmount", type: "real", formula, intermediate: false, replace: false }],
  } : excel ? { kind: "excel_import", source: {
    source_path: sourcePath, header_rows: 1, whole_sheet: true, sheet_method: "По имени", sheet: "Sales 2026",
  } } : regression ? {
    kind: "lin_regression", mode: "enter", target_field: "Y", input_fields: ["X"], normalization: "none", intercept: true,
    training: { status: "trained", node: identity("target"), execution_id: "training", source: [{ node: identity("input"), input: 0, output: 0 }] },
  } : { kind: "auto_correlation", output_port: 0, field: "X", domain: "time", lag_count: 8, pacf: false }
  const apply = execution(3, "target",
    calculator ? "transform.calculator" : excel ? "imports.excel" : regression ? "datamining.lin_regression" : "research.auto_correlation",
    calculator ? "expression" : excel ? "xlsx" : regression ? "enter" : "time_domain", config, {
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

test.each(["research-autocorrelation-lags", "datamining-linregression-fit", "imports-excel-sheet", "transform-calculator-formula"] as const)(
  "%s accepts a verified native read and its matching export", async id => {
    const dir = await mkdtemp(path.join(tmpdir(), "node-wave-native-"))
    try { expect(await nativeFixture(dir, { case: id })).toEqual({ errors: [], failures: [] }) }
    finally { await rm(dir, { recursive: true, force: true }) }
  },
)

test.each([
  ["formula", 'Expression="Qty * UnitPrice - Discount"', 'Expression="Qty * UnitPrice + Discount"'],
  ["field name", 'Name="NetAmount"', 'Name="WrongAmount"'],
  ["field type", 'Name="NetAmount" DataType="dtFloat"', 'Name="NetAmount" DataType="dtInteger"'],
])("calculator rejects a changed saved %s with unchanged readback and CSV", async (_, find, replacement) => {
  const dir = await mkdtemp(path.join(tmpdir(), "node-wave-calculator-"))
  try {
    expect(await nativeFixture(dir, {
      case: "transform-calculator-formula", savedXml: xml => xml.replace(find, replacement),
    })).toEqual({ errors: [], failures: ["events/XML: case settings or required execution sequence differ"] })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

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

const wave14NativeCases = ["imports-text-delimited", "exports-text-formatted", "integration-restrequest-local"] as const
const wave14Source = "/user/delivered-"
type Wave14Case = typeof wave14NativeCases[number]
type Wave14FixtureOptions = {
  csv?: (csv: string) => string
  savedImport?: (xml: string) => string
  savedExport?: (xml: string) => string
  savedPort?: number
  inputHash?: string
  fileExecution?: string
  sample?: (rows: { type: string; value: string | number | null; is_null: boolean }[][]) => void
  observed?: (values: Record<string, unknown>) => void
  network?: "missing" | "late" | "foreign"
  restNetworkTool?: boolean
  additionalEvents?: string[]
}

async function wave14Fixture(dir: string, id: Wave14Case, options: Wave14FixtureOptions = {}) {
  const rest = id === "integration-restrequest-local", formatted = id === "exports-text-formatted"
  const task = path.join(tasksDir, id), artifact = path.join(dir, "artifact")
  const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
  const csv = options.csv?.(oracle) ?? oracle
  const destination = wave14Source + (rest ? "response.json" : formatted ? "dispatch.csv" : "receipts.csv")
  const delimiter = formatted ? ";" : ",", marker = id === "imports-text-delimited" ? "NULL" : "?"
  const types = rest ? ["integer", "string"] : formatted ? ["string", "string", "integer"] : ["string", "string", "integer", "real"]
  const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", string: "dtString" }
  const parsed = parseCsv(oracle, delimiter)
  if ("error" in parsed) throw Error(parsed.error)
  const [header, ...rows] = parsed.rows
  const schema = header!.map((name, i) => ({ index: i, name, type: types[i]! }))
  const sample = rows.map(row => row.map((text, i) => ({
    type: types[i]!, is_null: text === marker, value: text === marker ? null : types[i] === "string" ? text : Number(text),
  })))
  options.sample?.(sample)
  const output = { ports: [{ port: 0, port_guid: "target-0", execution_id: "execution-target", fresh: true,
    precision: { numbers_verified: true, limitations: [] }, schema, sample_complete: true,
    sample_rows: sample.length, row_count: sample.length, sample }] }
  const columns = schema.map(field => `<Item Name="${field.name}" DataType="${xmlTypes[field.type]}" UsageType="utActive"/>`).join("")
  const source = rest
    ? `<Item Guid="target" VendorGuid="60057aa1-1f12-4567-8abc-6c16498c1bcd">
        <InputPorts><Item Name="Connection" Guid="connection-in"/><Item Name="Data" Guid="unused-data-in"/></InputPorts>
        <OutputPorts><Item Name="Data" Guid="target-0"/><Item Name="Data_1" Guid="target-1"/></OutputPorts>
        <Component xsi:type="component.integration.RestRequest" UseResponseStub="true" ResponseStub="${destination}"/>
      </Item>`
    : packageNode("target", "TBGImportTextFile", [], ["DataSet"],
      `FileName="${destination}" CodePage="65001" DelimiterChar="," DecimalSeparator="." ValueNull="NULL"`,
      `<ColumnDefs>${columns}</ColumnDefs>`)
      .replace('Guid="target"', 'Guid="target" VendorGuid="dd767700-1321-4c70-ab92-2acfc4db4492"')
  const exporter = packageNode("export", "TBGExportTextFile", ["DataSource"], [],
    `FileName="${resultPath}" CodePage="65001" DelimiterChar="${delimiter}" CaptionType="ctUseColumnNames"
      DecimalSeparator="." ValueNull="${marker}" WriteBOM="false" LineEnding="leUnix"`)
    .replace('Guid="export"', 'Guid="export" VendorGuid="767b14f8-3852-4463-9ede-7345c4ddb183"')
  const connection = rest ? packageNode("connection", "TBGReferenceNodeComponent", [], ["Connection"]) : ""
  const serviceLink = rest ? '<Item><SourcePort NodeGuid="connection" PortGuid="connection-0"/><TargetPort NodeGuid="target" PortGuid="connection-in"/></Item>' : ""
  const xml = `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
    <Nodes>${options.savedImport?.(source) ?? source}${options.savedExport?.(exporter) ?? exporter}</Nodes>
    <ServiceNodes>${connection}</ServiceNodes><ServiceLinks>${serviceLink}</ServiceLinks>
    <Links>${packageLink("target", "export", options.savedPort ?? 0)}</Links>
  </WorkFlow></Unit>`

  await attemptMetadata(dir, id)
  await mkdir(artifact, { recursive: true })
  const zip = Bun.spawnSync(["python3", "-B", "-c",
    "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as package: package.writestr('Unit_0/Unit.xml', sys.argv[2])",
    path.join(artifact, "package.lgp"), xml])
  if (zip.exitCode !== 0 || !await unzip(path.join(artifact, "package.lgp"), path.join(artifact, "unpacked")))
    throw Error(zip.stderr.toString())

  const input = await Bun.file(path.join(task, "inputs", path.basename(destination).slice("delivered-".length))).bytes()
  const delivery = toolEvent(1, "artifact_deliver", { operation_id: "delivery", artifact_id: "input-file" },
    { operation_id: "delivery", state: "settled", outcome: {
      status: "SUCCEEDED", destination, upload_operation_id: "upload", upload_completion_verified: true,
      cleanup_complete: true, bytes: input.length, sha256: options.inputHash ?? digest(input),
    } })
  const simulation = { enabled: true, file_path: destination }
  const connectionSetup = { name: "Offline parcels", method: "GET", base_url: "https://offline.example.invalid/parcels" }
  const parameters = rest ? { connection: connectionSetup, query_parameters: [], simulation }
    : { source: { kind: "verified_delivery", upload_operation_id: "upload", artifact_id: "input-file" } }
  const observed: Record<string, unknown> = rest ? {
    kind: "rest_request", method: "GET", query_parameters: [], simulation,
    connection: { ...connectionSetup, authentication: "none", query_parameters: [], reference_node_id: "connection" },
  } : {
    kind: "text_import", source: { source_path: destination, first_line_as_title: true },
    format: { delimiter: ",", decimal_separator: ".", text_qualifier: '"', null_marker: "NULL" },
  }
  options.observed?.(observed)
  const apply = execution(2, "target", rest ? "integration.rest_request" : "imports.text", rest ? "request" : "delimited",
    observed, { port: 0, output, parameters })
  const exported = execution(3, "export", "exports.text", "delimited", {
    kind: "text_export", destination: resultPath, format: "delimited",
    settings: { encoding: 65001, delimiter, header: 1, bom: false, line_ending: 0,
      text_qualifier: '"', decimal_separator: ".", null_marker: marker },
    input_mapping: { port: 0, fields: schema.map(field => ({ ...field, source_name: field.name })) },
  }, {
    inputs: [{ source: identity("target"), output: 0, input: 0 }],
    output: { file_artifacts: [{ destination: resultPath, execution_id: options.fileExecution ?? "execution-export",
      freshness_basis: "explicit_replace_and_completed_native_execution",
      bytes: new TextEncoder().encode(csv).length, sha256: digest(csv) }] },
  })
  const events = [delivery, apply, exported]
  if (options.restNetworkTool) events.push(toolEvent(4, "test_connection", {}, {}))
  events.push(...(options.additionalEvents ?? []))
  await Bun.write(path.join(dir, "events.jsonl"), events.join("\n"))
  await Bun.write(path.join(artifact, "results", path.basename(resultPath)), csv)
  if (rest && options.network !== "missing") await Bun.write(path.join(dir, "network-policy.json"), JSON.stringify({
    external_egress: "denied", connection_probe_disabled: true, session_id: "offline",
    operation_id: "operation-target", execution_id: options.network === "foreign" ? "other-run" : "execution-target",
    active_from_ms: options.network === "late" ? 5 : 1, active_through_ms: 12,
  }))
  return validateNodeAttempt(task, dir)
}

test.each([
  ["connection_rest", { action: "test", scope: "list" }],
  ["connection_manage", { action: "batch_test" }],
  ["connection_manage", { action: "set_active", active: true }],
  ["connection_manage", { action: "batch_set_active", active: true }],
])("REST simulation CLI rejects %s %j", async (tool, input) => {
  const id = "integration-restrequest-local"
  const dir = await mkdtemp(path.join(tmpdir(), "wave14-rest-cli-"))
  try {
    await wave14Fixture(dir, id, {
      additionalEvents: [toolEvent(4, tool, input, {})],
    })
    const result = Bun.spawnSync([process.execPath, "script/check-node-artifacts.ts", path.join(tasksDir, id), dir],
      { cwd: evalsRoot, stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode).toBe(1)
    expect(result.stdout.toString() + result.stderr.toString()).toContain("network denial")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

async function validateRestEvents(events: string[]) {
  const dir = await mkdtemp(path.join(tmpdir(), "wave14-rest-"))
  try {
    return await wave14Fixture(dir, "integration-restrequest-local", { additionalEvents: events })
  } finally { await rm(dir, { recursive: true, force: true }) }
}

test.each([
  ["REST connect", toolEvent(4, "connection_rest", { action: " CoNnEcT " }, {})],
  ["REST verify", toolEvent(4, "connection_rest", { verify: true }, {})],
  ["ClickHouse test", toolEvent(4, "connection_clickhouse", { action: "test" }, {})],
  ["ClickHouse connect", toolEvent(4, "connection_clickhouse", { action: "connect" }, {}).replace("loginom_dock_", "dock_")],
  ["warehouse verify", toolEvent(4, "connection_warehouse", { parameters: { verify: true } }, {})],
  ["SQLite connection-card test", toolEvent(4, "connection_card", { action: "test_sqlite" }, {})],
  ["action-run connection test", toolEvent(4, "action_run",
    { action_key: "connection.rest", parameters: { action: "test" } }, {})],
  ["action-run network probe", toolEvent(4, "action_run",
    { action_key: "network.probe", parameters: {} }, {})],
  ["action-run foreign REST operation", toolEvent(4, "action_run",
    { action_key: "node.apply", operation_id: "foreign", parameters: { target: { type: "integration.rest_request" } } }, {})],
  ["inspection of a connection test", toolEvent(4, "operation_inspect", { operation_id: "probe" },
    { output: { outcome: { operation_id: "probe", action_key: "connection.rest", output: { action: "test" } } } })],
  ["inspection of a foreign REST operation", toolEvent(4, "operation_inspect", { operation_id: "foreign" },
    { output: { outcome: JSON.stringify({ operation_id: "foreign", action_key: "node.apply",
      output: { configuration: { readback: { kind: "rest_request" } } } }) } })],
  ["inspection with malformed outcome JSON", toolEvent(4, "operation_inspect", {},
    { output: { outcome: "{" } })],
  ["inspection with malformed receipt JSON", toolEvent(4, "operation_inspect", {}, "{")],
  ["inspection with a non-object outcome", toolEvent(4, "operation_inspect", {},
    { output: { outcome: "[]" } })],
])("REST simulation rejects %s", async (_, event) => {
  expect(await validateRestEvents([event])).toEqual({
    errors: [], failures: ["events: REST simulation requires attempt-bound external network denial"],
  })
})

test.each([
  ["batch_test", { action: "batch_test" }],
  ["activation", { action: "set_active", active: true }],
  ["batch activation", { action: "batch_set_active", active: true }],
  ["omitted active flag", { action: "set_active" }],
  ["non-boolean active flag", { action: "batch_set_active", active: "false" }],
  ["provider-specific probe", { action: " Warehouse.Probe_Metadata " }],
  ["provider-specific connect", { action: "reconnect-connect-sqlite" }],
])("REST simulation rejects connection management %s in all Dock receipts", async (_, parameters) => {
  const events = [
    toolEvent(4, "connection_manage", parameters, {}),
    toolEvent(4, "connection_card", { parameters }, {}),
    toolEvent(4, "action_run", { action_key: "connection.manage", parameters }, {}),
    toolEvent(4, "operation_inspect", {}, { output: { outcome: {
      action_key: "connection.manage", output: parameters,
    } } }),
  ]
  for (const event of events) {
    expect(await validateRestEvents([event])).toEqual({
      errors: [], failures: ["events: REST simulation requires attempt-bound external network denial"],
    })
  }
})

test.each([
  { action: "list" }, { action: "read" }, { action: "read_access" },
  { action: "set_active", active: false }, { action: "batch_set_active", active: false },
])("REST simulation accepts safe connection management %j", async parameters => {
  const events = [
    toolEvent(4, "connection_manage", parameters, {}),
    toolEvent(4, "action_run", { action_key: "connection.manage", parameters }, {}),
    toolEvent(4, "operation_inspect", {}, { output: { outcome: {
      action_key: "connection.manage", parameters, output: parameters.action === "set_active"
        ? { action: parameters.action, ...inactiveConnection } : { action: parameters.action },
    } } }),
  ]
  expect(await validateRestEvents(events)).toEqual({ errors: [], failures: [] })
})

const inactiveConnection = { connection_id: "first", active: false, status: "off" }
const activeConnection = { connection_id: "second", active: true, status: "on" }
const failedConnection = { ...inactiveConnection, status: "error" }

test.each([
  { name: "batch deactivation", output: { results: [{ ...inactiveConnection, status: "ok" }] }, pass: true },
  { name: "batch activation", output: { results: [activeConnection] }, pass: false },
  { name: "mixed results", output: { results: [inactiveConnection, activeConnection] }, pass: false },
  { name: "failed row", output: { results: [inactiveConnection, failedConnection] }, pass: false },
  { name: "failed batch", output: { status: "error", results: [inactiveConnection] }, pass: false },
  { name: "empty batch", output: { results: [] }, pass: false },
  { name: "missing results", output: { active: false }, pass: false },
  { name: "explicit batch deactivation", parameters: { active: false }, output: {}, pass: true },
  { name: "explicit batch deactivation with a failed row", parameters: { active: false },
    output: { results: [failedConnection] }, pass: false },
  { name: "explicit batch deactivation with a failed output", parameters: { active: false },
    output: { status: "error" }, pass: false },
  { name: "explicit batch deactivation with an empty result", parameters: { active: false },
    output: { results: [] }, pass: false },
  { name: "single deactivation", action: "set_active", output: inactiveConnection, pass: true },
  { name: "failed single activation", action: "set_active", output: failedConnection, pass: false },
])("REST simulation CLI checks a retained connection receipt: $name", async ({ action, parameters, output, pass }) => {
  const id = "integration-restrequest-local"
  const dir = await mkdtemp(path.join(tmpdir(), "wave14-rest-cli-"))
  try {
    const receipt = { output: { outcome: {
      action_key: "connection.manage", parameters, output: { action: action ?? "batch_set_active", ...output },
    } } }
    await wave14Fixture(dir, id, { additionalEvents: [toolEvent(4, "operation_inspect", {}, receipt)] })
    const result = Bun.spawnSync([process.execPath, "script/check-node-artifacts.ts", path.join(tasksDir, id), dir],
      { cwd: evalsRoot, stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode).toBe(pass ? 0 : 1)
    expect(JSON.parse(result.stdout.toString())).toEqual({
      verdict: pass ? "PASS" : "FAIL",
      errors: [],
      failures: pass ? [] : ["events: REST simulation requires attempt-bound external network denial"],
    })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("REST simulation accepts read-only inspection of the same REST operation", async () => {
  const receipt = {
    operation_id: "operation-target", action_key: "operation.inspect",
    output: { outcome: { operation_id: "operation-target", action_key: "node.apply",
      output: { configuration: { readback: { kind: "rest_request" } } } } },
  }
  const events = [
    toolEvent(4, "connection_rest", { action: "read" }, {}),
    toolEvent(5, "operation_inspect", { operation_id: "operation-target" }, [
      JSON.stringify(receipt),
      JSON.stringify({ kind: "dock_outcome_verification", operation_id: "operation-target" }),
    ].join("\n\n")),
  ]
  expect(await validateRestEvents(events)).toEqual({ errors: [], failures: [] })
})

function restTextEvent(timestamp: unknown, sessionID = "offline") {
  return JSON.stringify({ type: "text", sessionID, timestamp, part: { type: "text", text: "Simulation fixture" } })
}

test.each([
  ["REST connection test before isolation", toolEvent(0, "connection_rest", { action: "test" }, {})],
  ["event before isolation", restTextEvent(0)],
  ["event after isolation", restTextEvent(13)],
  ["event without a timestamp", restTextEvent(undefined)],
  ["event with a nonnumeric timestamp", restTextEvent("8")],
  ["tool with a missing start", toolEvent(4, "connection_rest", { action: "read" }, {}).replace('"start":8,', "")],
  ["tool started before isolation", toolEvent(4, "connection_rest", { action: "read" }, {}).replace('"start":8', '"start":0')],
  ["unknown event type", restTextEvent(8).replace('"type":"text"', '"type":"unknown"')],
  ["unexpected tool part type", toolEvent(4, "connection_rest", { action: "read" }, {}).replace('"type":"tool"', '"type":"text"')],
])("REST session evidence rejects %s", async (_, event) => {
  expect(await validateRestEvents([event])).toEqual({
    errors: [], failures: ["events: REST simulation requires attempt-bound external network denial"],
  })
})

test("REST session evidence accepts full isolation coverage, scoped to the matching session", async () => {
  expect(await validateRestEvents([
    restTextEvent(1), restTextEvent(12), restTextEvent(13, "other"),
    JSON.stringify({ type: "session.status", sessionID: "offline", timestamp: 12, status: { type: "idle" } }),
  ])).toEqual({ errors: [], failures: [] })
})

test.each([...wave14NativeCases])("%s accepts complete session-bound native evidence", async id => {
  const dir = await mkdtemp(path.join(tmpdir(), "wave14-native-"))
  try {
    expect(await wave14Fixture(dir, id)).toEqual({ errors: [], failures: [] })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

const wave14Negatives: [Wave14Case, string, Wave14FixtureOptions, string][] = [
  ["imports-text-delimited", "numeric Code", { sample: rows => { rows[0]![0]!.value = 7 } }, "complete, ordered native read"],
  ["imports-text-delimited", "literal NULL", { sample: rows => { rows[2]![1] = { type: "string", value: "NULL", is_null: false } } }, "complete, ordered native read"],
  ["imports-text-delimited", "wrong native type", { savedImport: xml => xml.replace('Name="Code" DataType="dtString"', 'Name="Code" DataType="dtInteger"') }, "inputs:"],
  ["imports-text-delimited", "wrong delivered bytes", { inputHash: "foreign" }, "inputs:"],
  ["exports-text-formatted", "comma-separated bytes", { csv: value => value.replaceAll(";", ",") }, "Байты CSV"],
  ["exports-text-formatted", "CRLF bytes", { csv: value => value.replaceAll("\n", "\r\n") }, "Байты CSV"],
  ["exports-text-formatted", "UTF-8 BOM", { csv: value => "\uFEFF" + value }, "Байты CSV"],
  ["exports-text-formatted", "missing final LF", { csv: value => value.trimEnd() }, "Байты CSV"],
  ["exports-text-formatted", "wrong saved delimiter", { savedExport: xml => xml.replace('DelimiterChar=";"', 'DelimiterChar=","') }, "export:"],
  ["exports-text-formatted", "foreign file execution", { fileExecution: "old-export" }, "export:"],
  ["integration-restrequest-local", "wrong saved port", { savedPort: 1 }, "graph:"],
  ["integration-restrequest-local", "foreign component", { savedImport: xml => xml.replace("component.integration.RestRequest", "TBGOther") }, "graph:"],
  ["integration-restrequest-local", "no vendor", { savedImport: xml => xml.replace(/ VendorGuid="[^"]+"/, "") }, "events/XML:"],
  ["integration-restrequest-local", "simulation disabled in XML", { savedImport: xml => xml.replace('UseResponseStub="true"', 'UseResponseStub="false"') }, "events/XML:"],
  ["integration-restrequest-local", "alternate URL", { observed: rb => { rb.connection = { base_url: "https://other.invalid" } } }, "events/XML:"],
  ["integration-restrequest-local", "request ID starts at one", { sample: rows => { rows[0]![0]!.value = 1 } }, "complete, ordered native read"],
  ["integration-restrequest-local", "rewritten raw response", { sample: rows => { rows[0]![1]!.value = JSON.stringify(JSON.parse(String(rows[0]![1]!.value))) } }, "complete, ordered native read"],
  ["integration-restrequest-local", "missing network policy", { network: "missing" }, "network denial"],
  ["integration-restrequest-local", "network policy starts too late", { network: "late" }, "network denial"],
  ["integration-restrequest-local", "network policy for another attempt", { network: "foreign" }, "network denial"],
  ["integration-restrequest-local", "connection test tool", { restNetworkTool: true }, "network denial"],
]

test.each(wave14Negatives)("%s rejects %s", async (id, _, options, message) => {
  const dir = await mkdtemp(path.join(tmpdir(), "wave14-negative-"))
  try {
    const result = await wave14Fixture(dir, id, options)
    expect(result.errors).toEqual([])
    expect(result.failures.join(" ")).toContain(message)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("Union requires both delivered tables and their saved input order", async () => {
  const id = "transform-union-stack", task = path.join(tasksDir, id)
  const dir = await mkdtemp(path.join(tmpdir(), "wave12-union-"))
  try {
    await attemptMetadata(dir, id)
    const artifact = path.join(dir, "artifact")
    await mkdir(artifact, { recursive: true })
    const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
    const parsed = parseCsv(oracle, ",")
    if ("error" in parsed) throw Error(parsed.error)
    const [header, ...rows] = parsed.rows
    const types = ["integer", "string", "real"], nativeTypes = ["dtInteger", "dtString", "dtFloat"]
    const sample = rows.map(row => row.map((text, i) => ({
      type: types[i], is_null: text === "?", value: text === "?" ? null : i === 1 ? text : Number(text),
    })))
    const files = ["main.csv", "append.csv"]
    const inputs = files.map((name, i) => ({ id: `source${i}`, destination: `/user/${name}` }))
    const nodes = inputs.map(({ id, destination }, i) => packageNode(id, "TBGImportTextFile", [], ["DataSet"],
      `FileName="${destination}" ${csvSettings}`, `<ColumnDefs>${(i === 0 ? [0, 1, 2] : [2, 1, 0])
        .map(n => `<Item Name="${header![n]}" DataType="${nativeTypes[n]}" UsageType="utActive"/>`).join("")}</ColumnDefs>`))
    const [source, appended] = inputs
    const target = packageNode("target", "TBGUnionDataEngine", ["DataSource", "DataSource_1"], ["DataSource"])
    const exporter = packageNode("export", "TBGExportTextFile", ["DataSource"], [],
      `FileName="${resultPath}" CaptionType="ctUseColumnNames" ${csvSettings}`)
    const link = (from: string, input: number) => packageLink(from, "target").replace('NodeGuid="target" PortGuid="target-0"', `NodeGuid="target" PortGuid="target-${input}"`)
    const xml = `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
      <Nodes>${nodes.join("")}${target}${exporter}</Nodes>
      <Links>${link(source!.id, 0)}${link(appended!.id, 1)}${packageLink("target", "export")}</Links>
    </WorkFlow></Unit>`
    const zip = Bun.spawnSync(["python3", "-B", "-c",
      "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as package: package.writestr('Unit_0/Unit.xml', sys.argv[2])",
      path.join(artifact, "package.lgp"), xml])
    if (zip.exitCode !== 0 || !await unzip(path.join(artifact, "package.lgp"), path.join(artifact, "unpacked")))
      throw Error(zip.stderr.toString())

    const sources = await Promise.all(inputs.map(async ({ id, destination }, i) => {
      const transfer = { artifact_id: `input-${i}`, upload_operation_id: `upload-${i}` }
      const bytes = await Bun.file(path.join(task, "inputs", files[i]!)).bytes()
      return [
        toolEvent(i + 1, "artifact_deliver", { operation_id: `delivery-${i}`, artifact_id: transfer.artifact_id },
          { operation_id: `delivery-${i}`, state: "settled", outcome: {
            status: "SUCCEEDED", destination, upload_operation_id: transfer.upload_operation_id,
            upload_completion_verified: true, cleanup_complete: true, bytes: bytes.length, sha256: digest(bytes),
          } }),
        execution(i + 3, id, "imports.text", "delimited",
          { kind: "text_import", source: { source_path: destination, first_line_as_title: true }, format: { delimiter: "," } },
          { parameters: { source: { kind: "verified_delivery", ...transfer } } }),
      ]
    }))
    const apply = (reverse = false) => execution(5, "target", "transform.union_data", "append_all",
      { kind: "union", prefixes: { enabled: false }, tables: [{ port: 1,
        fields: ["Value", "Code", "BatchID"].map(name => ({ source: name, main: name })) }] }, {
        inputs: inputs.map(({ id }, index) => ({ source: identity(id), output: 0, input: reverse ? 1 - index : index })),
        port: 0, output: { ports: [{ port: 0, port_guid: "target-0", execution_id: "execution-target", fresh: true,
          precision: { numbers_verified: true, limitations: [] },
          schema: header!.map((name, index) => ({ name, index, type: types[index] })),
          sample_complete: true, sample_rows: sample.length, row_count: sample.length, sample }] },
      })
    const exportRun = execution(6, "export", "exports.text", "delimited", { kind: "text_export", destination: resultPath },
      { inputs: [{ source: identity("target"), output: 0, input: 0 }], output: { file_artifacts: [{
        destination: resultPath, execution_id: "execution-export", freshness_basis: "native_absence_check_and_completed_execution",
        bytes: new TextEncoder().encode(oracle).length, sha256: digest(oracle),
      }] } })
    const deliveries = sources.map(pair => pair[0]!)
    const imports = sources.map(pair => pair[1]!)
    const events = path.join(dir, "events.jsonl")
    await Bun.write(path.join(artifact, "results", path.basename(resultPath)), oracle)
    await Bun.write(events, [...deliveries, ...imports, apply(), exportRun].join("\n"))
    expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: [] })
    await Bun.write(events, [deliveries[0]!, ...imports, apply(), exportRun].join("\n"))
    expect((await validateNodeAttempt(task, dir)).failures.join(" ")).toContain("inputs:")
    await Bun.write(events, [...deliveries, ...imports, apply(true), exportRun].join("\n"))
    expect((await validateNodeAttempt(task, dir)).failures.join(" ")).toContain("execution is not linked")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

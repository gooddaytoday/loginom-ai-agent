import { expect, test } from "bun:test"
import { cp, mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { evalsRoot } from "../src/config"
import { nodeCaseChecks, validateNodeAttempt, validateNodeRun } from "../src/node-evals"
import { emptyResult } from "../src/run"
import { loadTasks } from "../src/task"
import { runNodeEvals } from "../src/node-runner"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const cases = ["transform-colunion-named", "transform-enrich-composite", "transform-slidingwindow-diff", "transform-ungroupdata-null"]
const wave4 = ["imports-lgd-standalone", "preprocessing-binning-count", "preprocessing-elimoutlier-mean", "research-corranalysis-pairs"]
const resultName = "fixture.result.csv"
const stages = ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" }))

test("the node-eval collection loads each new code-only case", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of [...cases, ...wave4]) expect(tasks.find(task => task.id === id)?.oracle).toBe("oracle.csv")
})

test.each(cases)("%s oracle reproduces the recorded CSV and input provenance", async id => {
  const taskDir = path.join(tasksDir, id)
  const runs = id === "transform-slidingwindow-diff"
    ? [["oracle.csv"], ["window-oracle.csv", "--window"]] : [["oracle.csv"]]
  for (const [file, ...args] of runs) {
    const program = Bun.spawn(["python3", "-B", "oracle.py", ...args], { cwd: taskDir, stdout: "pipe" })
    const output = await new Response(program.stdout).text()
    expect(await program.exited).toBe(0)
    expect(output).toBe(await Bun.file(path.join(taskDir, file!)).text())
  }
  const { sha256 } = await Bun.file(path.join(taskDir, "oracle-provenance.json")).json()
  for (const [file, hash] of Object.entries(sha256)) {
    const bytes = await Bun.file(path.join(taskDir, file)).bytes()
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(hash as string)
  }
  const task = await Bun.file(path.join(taskDir, "task.json")).json()
  expect(task.prompt).toBe((await Bun.file(path.join(taskDir, "prompt.md")).text()).trimEnd())
})

function fixtureNode(id: string, type: string, inputs: string[], outputs: string[], attributes = "", settings = "", sockets = "") {
  const ports = (names: string[]) => names.map((name, i) => `<Item Guid="${i}" Name="${name}"/>`).join("")
  return `<Item Guid="${id}"><InputPorts>${ports(inputs)}</InputPorts><OutputPorts>${ports(outputs)}</OutputPorts>
    <Component><Engine xsi:type="${type}" ${attributes}>${settings}</Engine>${sockets}</Component></Item>`
}

function fixtureLink(from: string, to: string, targetPort = 0) {
  return `<Item><SourcePort NodeGuid="${from}" PortGuid="0"/><TargetPort NodeGuid="${to}" PortGuid="${targetPort}"/></Item>`
}

const session = "tabular-case-session"
const node = { document_id: "document", workflow_id: "workflow", node_id: "target" }
const calcNode = { ...node, node_id: "calculator" }
const sourceNode = { ...node, node_id: "source0" }
const lgdPath = "/user/upload-source.lgd"
const lgdSha256 = "f748f8652775e1173a34c91fe83c5ffe2d51f3b4985e2d612dbab5d086d18725"
const formats = 'CodePage="65001" DelimiterChar="," DecimalSeparator="." ValueNull="?"'
const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", boolean: "dtBoolean", datetime: "dtDateTime", string: "dtString" }

function configuration(id: string) {
  const training = { status: "trained", node, execution_id: "train", source: [{ node: sourceNode, input: 0, output: 0 }] }
  switch (id) {
    case "imports-lgd-standalone": {
      const source = { source_path: lgdPath, checksum: true, compression: "LZ4", written_checksum: "Сжатых данных", connection: "Локальное" }
      return { type: "imports.lgd", mode: "native", engine: `FileName="${lgdPath}"`,
        readback: { kind: "lgd_import", source }, wrong: { source: { ...source, checksum: false } } }
    }
    case "preprocessing-binning-count": {
      const intervals = [
        { number: 0, lower: 0, upper: 10, label: "[0..10]", lower_included: true, upper_included: true },
        { number: 1, lower: 10, upper: 20, label: "(10..20]", lower_included: false, upper_included: true },
      ]
      return { type: "preprocessing.binning", mode: "internal", engine: "",
        readback: { kind: "binning", field: "X", type: "real", method: "count", size: 2, limits: [0, 20], rounding: false, open_ends: false,
          state: "materialized", intervals, training: { ...training, model: { state: "materialized", intervals } } },
        wrong: { method: "width" } }
    }
    case "preprocessing-elimoutlier-mean":
      return { type: "preprocessing.elim_outlier", mode: "edit", engine: "",
        readback: { kind: "elim_outlier", ordered: false, training_basis: "current_input", training,
          fields: [{ name: "X", method: "sd", outlier_factor: 1, extreme_factor: 2, outlier_policy: "mean", extreme_policy: "mean" }] },
        wrong: { training: { status: "not_requested" } } }
    case "research-corranalysis-pairs":
      return { type: "research.corr_analysis", mode: "pearson", engine: 'CorrTypes="caPirson"',
        readback: { kind: "corr_analysis", first_set: ["X", "Y"], second_set: ["Z", "W"], coefficients: ["pearson"] },
        wrong: { first_set: ["RowID", "X", "Y"] } }
    case "transform-colunion-named":
      return { type: "transform.col_union_data", mode: "positional", engine: 'TailsAlignType="tatMax"',
        readback: { kind: "col_union", settings: { row_count: "maximum", padding: "null" } },
        wrong: { settings: { row_count: "maximum", padding: "repeat" } } }
    case "transform-enrich-composite":
      return { type: "transform.enrich_data", mode: "left", engine: 'UsePrefixes="true" NamePrefix="Ref" DisplayNamePrefix="Lookup"',
        readback: { kind: "enrich", prefixes: { enabled: true, name: "Ref", label: "Lookup" },
          tables: [{ port: 1, native_index: 1, keys: [{ main: "Code", lookup: "Code" }, { main: "Zone", lookup: "Zone" }] }] },
        wrong: { tables: [{ port: 1, native_index: 1, keys: [{ main: "Code", lookup: "Code" }] }] } }
    case "transform-slidingwindow-diff":
      return { type: "transform.sliding_window", mode: "lag", engine: "",
        readback: { kind: "sliding_window", incomplete_records: "drop_added", output_port: 0,
          windows: [{ field: "RowID", history: 0, horizon: 0 }, { field: "Value", history: 1, horizon: 0 }] },
        wrong: { incomplete_records: "drop_all_incomplete" } }
    case "transform-ungroupdata-null": {
      const ungroup = { keys: [{ total: "Group", support: "Group" }], value_field: "Total", item_field: "Item",
        share_field: "Share", rounding: { format: "none" }, balance: "none" }
      return { type: "transform.ungroup_data", mode: "shares", engine: "",
        readback: { kind: "ungroup", ungroup }, wrong: { ungroup: { ...ungroup, balance: "last" } } }
    }
    default:
      throw Error(`unrecognized test case: ${id}`)
  }
}

function fieldType(name: string, id: string) {
  if (wave4.includes(id)) {
    if (["Id", "RowID", "X_Number", "X_OutOfBins", "BoundsDataType", "Number"].includes(name)) return "integer"
    if (["Active", "X_LowBoundIncl", "X_UppBoundIncl", "X_LowLimOpen", "X_UppLimOpen", "LowLimitOpen", "UppLimitOpen"].includes(name)) return "boolean"
    if (name === "Occurred") return "datetime"
    if (["Amount", "X", "Y", "Z", "W", "Pirson", "X_LowBound", "X_UppBound", "LowBound", "UppBound",
      "LowBoundQuota", "UppBoundQuota", "BinQuota", "LowDev", "UppDev"].includes(name)) return "real"
    return "string"
  }
  if (name === "Code" && id === "transform-enrich-composite") return "integer"
  if (["Name", "RefName", "Code", "MainCode", "AttachedCode", "Zone", "Group", "Item"].includes(name)) return "string"
  return ["Amount", "Rate", "Total", "Total_Rounded", "Share", "OutputValue"].includes(name) ? "real" : "integer"
}

function event(index: number, tool: string, input: unknown, output: unknown) {
  const toolName = tool.startsWith("artifact_") ? "loginom_dock_" + tool : "loginom_dock_node_" + tool
  return JSON.stringify({ type: "tool_use", sessionID: session, part: { type: "tool", id: String(index), tool: toolName,
    state: { status: "completed", input, output: JSON.stringify(output), time: { start: index * 2, end: index * 2 + 1 } } } })
}

async function fixture(id: string, runDir: string) {
  const casesDir = path.join(runDir, "cases")
  const taskDir = path.join(casesDir, id)
  await cp(path.join(tasksDir, id), taskDir, { recursive: true })
  const { required_type_fragments: [source, next], path: { to: exporter }, inputs } = await Bun.file(path.join(taskDir, "acceptance.json")).json()
  const attemptDir = path.join(runDir, id, "1")
  const artifactDir = path.join(attemptDir, "artifact")
  const resultPath = path.join(artifactDir, "results", resultName)
  const cleanupPath = path.join(attemptDir, "cleanup.json")
  const result = {
    ...emptyResult(id, 1, false), status: "completed", judge_status: "skipped", session_id: session,
    environment_cleanup: { status: "confirmed", evidence: "cleanup.json", error: null },
  }
  const cleanup = { result: result.environment_cleanup, processes: { status: "confirmed" }, stages }
  await Bun.write(path.join(attemptDir, "result.json"), JSON.stringify(result))
  await Bun.write(cleanupPath, JSON.stringify(cleanup))
  await Bun.write(path.join(runDir, "summary.json"), JSON.stringify({
    config: { repeat: 1 }, storage_leftovers: [], tasks: [{ id, attempts: [result] }],
  }))
  const oracleFile = path.join(taskDir, "oracle.csv")
  const oracle = await Bun.file(oracleFile).text()
  await Bun.write(resultPath, oracle)
  const diff = id === "transform-slidingwindow-diff"
  const composite = id === "transform-enrich-composite"
  const lgd = id === "imports-lgd-standalone"
  const target = lgd ? source : next

  const config = configuration(id)
  const [names, ...rows] = oracle.trimEnd().split("\n")
  const makeSchema = (header: string) => header.split(",").map((name, index) => ({ index, name,
    label: composite && name === "RefName" ? "LookupName" : name, type: fieldType(name, id),
    ...(lgd ? { data_kind: name === "Amount" ? "Непрерывный" : "Дискретный" } : {}) }))
  const finalSchema = makeSchema(names!)
  const schema = diff ? finalSchema.slice(0, -1) : finalSchema
  const sampleRows = (rows: string[][], schema: typeof finalSchema) => rows.map(row => row.map((raw, i) => {
    const type = schema[i]!.type
    const value = raw === "?" ? null : type === "boolean" ? raw === "True" : type === "real" ? Number(raw) : raw
    return { type, value, is_null: value === null }
  }))
  const date = "2024-02-29T12:30:00.000"
  const sample = sampleRows(lgd ? [
    ["5", "=SUM(A1:A2)", "10", date, "True"], ["4", "", "-2.5", date, "False"], ["3", "?", "?", "?", "?"],
    ["2", 'строка с "кавычкой"\nи переносом', "0", date, "False"], ["1", "Кириллица", "1234.56789", date, "True"],
  ] : rows.map(row => row.split(",")), finalSchema)
  const fields = schema.map(field => {
    const [source_field, side, n] = field.name.split("_")
    const sourceName = id === "transform-colunion-named"
      ? { MainCode: "Code", AttachedCode: "Code_1" }[field.name as "MainCode" | "AttachedCode"] ?? field.name
      : field.name
    const origin = config.mode === "lag" ? { source_field, offset: side ? Number(n) * (side === "H" ? -1 : 1) : 0 } : { source_name: sourceName }
    return { ...field, ...origin, excluded: false }
  })
  const readback = { node, mode: config.mode, scope: "observed_before_verified_finish", values_are: "observed_ui_values", ...config.readback,
    ...(config.mode === "lag" ? { fields } : { output_mapping: { port: 0, fields } }) }
  const port = { port: 0, port_guid: "0", fresh: true, execution_id: "exec", schema, sample: diff ? sample.map(row => row.slice(0, -1)) : sample, row_count: rows.length,
    sample_rows: rows.length, sample_complete: true, precision: { numbers_verified: true, limitations: [] } }
  if (lgd) Object.assign(port, { sample: [...sample].reverse(), row_count: sample.length, sample_rows: sample.length })
  const sidePortNumbers = config.mode === "internal" ? [1] : config.mode === "edit" ? [1, 2] : []
  const sidePorts = await Promise.all(sidePortNumbers.map(async number => {
    const [header, ...rows] = (await Bun.file(path.join(taskDir, `port-${number}-oracle.csv`)).text()).trimEnd().split("\n")
    const schema = makeSchema(header!)
    const sample = sampleRows(rows.map(row => row.split(",")), schema)
    return { ...port, port: number, port_guid: String(number), schema, sample, row_count: sample.length, sample_rows: sample.length }
  }))
  const ports = [port, ...sidePorts]
  if (sidePorts.length) Object.assign(readback, { output_mappings: ports.map(p => ({ port: p.port,
    fields: p.schema.map(field => ({ ...field, source_name: field.name })) })) })
  const request = { operation_id: "apply", document_id: node.document_id, workflow_ref: { workflow_id: node.workflow_id },
    target: { kind: "new", type: config.type }, mode: config.mode, finish: "execute", read: { ports: ports.map(p => p.port) },
    ...(lgd ? { parameters: { source: { kind: "verified_delivery", upload_operation_id: "upload", artifact_id: "artifact" } } } : {}) }
  const receipt = { operation_id: "apply", node, status: "SUCCEEDED", state: "settled", cleanup_complete: true,
    configuration: { status: "applied", readback }, execution: { status: "completed", execution_id: "exec" },
    output: { status: "complete", execution_id: "exec", ports } }
  const eventsPath = path.join(attemptDir, "events.jsonl")
  const calcRequest = { ...request, operation_id: "calc", target: { kind: "new", type: "transform.calculator" }, mode: "expression" }
  const calcReceipt = { ...receipt, node: calcNode, operation_id: "calc",
    configuration: { status: "applied", readback: { ...readback, node: calcNode, kind: "calculator", mode: "expression",
      expressions: [{ name: "Diff", type: "integer", formula: "Value - Value_H_1", replace: false, intermediate: false }],
      output_mapping: { port: 0, fields: finalSchema.map(f => ({ ...f, source_name: f.name, excluded: false })) } } },
    execution: { status: "completed", execution_id: "calc-exec" },
    output: { status: "complete", execution_id: "calc-exec", ports: [{ ...port, schema: finalSchema, sample, execution_id: "calc-exec" }] },
  }
  const sortNode = { ...node, node_id: "sort" }
  const sortRequest = { ...request, operation_id: "sort", target: { kind: "new", type: "transform.sorting" }, mode: "keys" }
  const sortReceipt = { ...receipt, node: sortNode, operation_id: "sort",
    configuration: { status: "applied", readback: { ...readback, node: sortNode, kind: "sorting", mode: "keys", keys: [{ name: "Id", direction: "DESC" }] } },
    execution: { status: "completed", execution_id: "sort-exec" },
    output: { status: "complete", execution_id: "sort-exec", ports: [{ ...port, sample, execution_id: "sort-exec" }] },
  }
  const delivery = (sha256: string) => event(0, "artifact_deliver", { operation_id: "delivery", artifact_id: "artifact" }, {
    operation_id: "delivery", state: "settled", outcome: {
      status: "SUCCEEDED", upload_operation_id: "upload", destination: lgdPath, bytes: 334, sha256,
      cleanup_complete: true, upload_completion_verified: true,
    },
  })
  const windowEvents = (output: unknown = receipt) => [...(lgd ? [delivery(lgdSha256)] : []),
    event(1, "apply", request, { operation_id: "apply", state: "running" }),
    event(2, "wait", { operation_id: "apply" }, output)].join("\n")
  const events = (output: unknown = receipt, calculation: unknown = calcReceipt) =>
    windowEvents(output) + (diff ? "\n" + event(3, "apply", calcRequest, calculation)
      : lgd ? "\n" + event(3, "apply", sortRequest, sortReceipt) : "")
  await Bun.write(eventsPath, events())

  const filenames: string[] = lgd ? [] : inputs.suffixes
  const columns = (fields: { name: string; type: string; label?: string }[]) => fields.map(f =>
    `<Item Name="${f.name}" DisplayName="${f.label ?? f.name}" DataType="${xmlTypes[f.type]}" UsageType="utActive"/>`).join("")
  const sources = await Promise.all(filenames.map(async (file, i) => {
    const header = (await Bun.file(path.join(taskDir, "inputs", file)).text()).split("\n")[0]!
    return fixtureNode(`source${i}`, source, [], ["DataSet"], `FileName="/user/upload-${file}" ${formats}`,
      `<ColumnDefs>${columns(header.split(",").map(name => ({ name, type: fieldType(name, id) })))}</ColumnDefs>`)
  }))
  const targetInputs = sources.map(() => "DataSource")
  const socket = (fields: typeof schema) =>
    `<OutputSockets><Item Name="DataSource"><Socket><DataSource><ColumnDefs>${columns(fields)}</ColumnDefs></DataSource></Socket></Item></OutputSockets>`
  const native = fixtureNode("target", target.startsWith("TBGColUnion") ? target + "Engine" : target,
    targetInputs, ports.map(() => "DataSource"), config.engine, "", socket(schema))
  const helper = diff ? "calculator" : composite || lgd ? "sort" : undefined
  const helperNode = diff ? fixtureNode("calculator", "TBGCalcData", ["DataSource", "Variables"], ["DataSource"], "",
    '<Expressions><Item Name="Diff" DataType="dtInteger" Expression="Value - Value_H_1"/></Expressions>', socket(finalSchema))
    : lgd ? fixtureNode("sort", "TBGSortingEngine", ["DataSource"], ["DataSource"], "",
      '<SortingColumns><Item Name="Id" SortDirection="sdDesc"/></SortingColumns>', socket(finalSchema))
    : composite ? fixtureNode("sort", "TBGSortingEngine", ["DataSource"], ["DataSource"], "",
      '<SortingColumns><Item Name="RowID"/></SortingColumns>') : ""
  const output = fixtureNode("export", exporter, ["DataSource"], [], `FileName="/user/${resultName}" ${formats} CaptionType="ctUseColumnNames"`)
  const sourceLinks = sources.map((_, i) => fixtureLink(`source${i}`, "target", i))
  const exportLink = helper ? fixtureLink("target", helper) + fixtureLink(helper, "export") : fixtureLink("target", "export")
  const nodes = [...sources, native, helperNode, output].join("")
  const links = [...sourceLinks, exportLink].join("")
  async function pack(nodeXml = nodes, linkXml = links) {
    const file = path.join(artifactDir, "unpacked/Unit_0/Unit.xml")
    await Bun.write(file, `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
      <Nodes>${nodeXml}</Nodes><Links>${linkXml}</Links></WorkFlow></Unit>`)
    const archive = Bun.spawn(["python3", "-c",
      "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], 'w'); z.write(sys.argv[2], 'Unit_0/Unit.xml'); z.close()",
      path.join(artifactDir, "package.lgp"), file])
    expect(await archive.exited).toBe(0)
  }
  const validate = () => validateNodeRun(runDir, [id], casesDir)
  async function fail(reason: string) {
    expect(await validate()).toMatchObject({ verdict: "FAIL", failures: expect.arrayContaining([expect.stringContaining(reason)]) })
  }

  await pack()
  return { taskDir, attemptDir, cleanupPath, cleanup, resultPath, oracle, nodes, pack, validate, fail,
    exportLink, sourceLinks, config, eventsPath, receipt, events, port, windowEvents, calcReceipt }
}

function testCases(title: string, check: (f: Awaited<ReturnType<typeof fixture>>, id: string) => Promise<void>, ids = cases) {
  test.each(ids)("%s " + title, async id => {
    const runDir = await mkdtemp(path.join(os.tmpdir(), "tabular-node-evals-"))
    try {
      await check(await fixture(id, runDir), id)
    } finally {
      await rm(runDir, { recursive: true, force: true })
    }
  })
}

testCases("validates the native result and rejects reordered columns", async f => {
  expect(await f.validate()).toMatchObject({ verdict: "PASS", errors: [], failures: [] })
  expect(await validateNodeAttempt(f.taskDir, f.attemptDir)).toEqual({ errors: [], failures: [] })
  const reversed = f.oracle.trimEnd().split("\n").map(row => row.split(",").reverse().join(",")).join("\n") + "\n"
  await Bun.write(f.resultPath, reversed)
  await f.fail("result:")
})

testCases("rejects wrong settings, a broken link, a missing read, and a substituted result", async f => {
  const { receipt, events } = f
  await Bun.write(f.eventsPath, events({
    ...receipt, configuration: { status: "applied", readback: { ...receipt.configuration.readback, ...f.config.wrong } },
  }))
  await f.fail("events:")

  await Bun.write(f.eventsPath, events({ ...receipt, output: { status: "partial" } }))
  await f.fail("events:")

  const sample = f.port.sample.map((row, i) => row.map((cell, j) =>
    i === 0 && j === 0 ? { ...cell, value: cell.type === "integer" ? "999" : "wrong" } : cell))
  await Bun.write(f.eventsPath, events({ ...receipt, output: { ...receipt.output, ports: [{ ...f.port, sample }] } }))
  await f.fail("events:")

  await Bun.write(f.eventsPath, events())
  await f.pack(f.nodes, f.sourceLinks.slice(1).join("") + f.exportLink)
  await f.fail("graph:")
  await f.pack()
  await Bun.write(f.resultPath, f.oracle.replace(/\n[^,]+,/, "\n999,"))
  await f.fail("result:")
})

testCases("requires native calculator read and saved Diff expression", async f => {
  await Bun.write(f.eventsPath, f.windowEvents())
  await f.fail("full calculator read")
  await Bun.write(f.eventsPath, f.events(f.receipt, { ...f.calcReceipt, output: { status: "partial" } }))
  await f.fail("full calculator read")
  await Bun.write(f.eventsPath, f.events())
  await f.pack(f.nodes.replace('Expression="Value - Value_H_1"', 'Expression="Value + Value_H_1"'))
  await f.fail("native Diff expression")
  await f.pack(f.nodes, f.sourceLinks.join("") + fixtureLink("target", "export"))
  await f.fail("source-to-export chain")
}, ["transform-slidingwindow-diff"])

testCases("requires the persisted ascending RowID sort", async f => {
  await f.pack(f.nodes.replace('<SortingColumns><Item Name="RowID"/>', '<SortingColumns><Item Name="RowID" SortDirection="sdDesc"/>'))
  await f.fail("ascending RowID sort")
}, ["transform-enrich-composite"])

testCases("rejects unconfirmed cleanup", async f => {
  await Bun.write(f.cleanupPath, JSON.stringify({ ...f.cleanup, result: { status: "failed" } }))
  expect(await f.validate()).toMatchObject({ verdict: "ERROR", errors: [expect.stringContaining("cleanup")] })
  expect(await validateNodeAttempt(f.taskDir, f.attemptDir)).toMatchObject({ errors: [expect.stringContaining("cleanup")] })
})

test("routing keeps Wave 1 IDs and fails closed for unregistered IDs", () => {
  for (const id of ["sliding-window-lag", "col-union-positional", "enrich-data-left", "variables-to-table-columns"])
    expect(nodeCaseChecks(id)).toEqual(["graph", "result"])
  expect(nodeCaseChecks("transform-other")).toBeUndefined()
  expect(nodeCaseChecks("constructor")).toBeUndefined()
})

testCases("verifies the Wave 4 graph, results and execution", async f => {
  expect(await f.validate()).toMatchObject({ verdict: "PASS", errors: [], failures: [] })
  expect(await validateNodeAttempt(f.taskDir, f.attemptDir)).toEqual({ errors: [], failures: [] })
  const { receipt, events } = f
  await Bun.write(f.eventsPath, events({
    ...receipt, configuration: { status: "applied", readback: { ...receipt.configuration.readback, ...f.config.wrong } },
  }))
  await f.fail("events:")
  await Bun.write(f.eventsPath, events())
  await f.pack(f.nodes, "")
  await f.fail("graph:")
  await f.pack()
  const [header, ...rows] = f.oracle.split("\n")
  await Bun.write(f.resultPath, [header!.split(",").reverse().join(","), ...rows].join("\n"))
  await f.fail("result:")
  await Bun.write(f.resultPath, f.oracle.replace(/\n[^,]+,/, "\n999,"))
  await f.fail("result:")
  await Bun.write(f.cleanupPath, JSON.stringify({ ...f.cleanup, processes: { status: "failed" } }))
  expect(await f.validate()).toMatchObject({ verdict: "ERROR", errors: [expect.stringContaining("cleanup")] })
}, wave4)

testCases("requires every native side port from the completed execution", async f => {
  const { receipt, events } = f
  const ports = receipt.output.ports
  for (const side of ports.slice(1)) {
    await Bun.write(f.eventsPath, events({ ...receipt, output: { ...receipt.output, ports: ports.filter(p => p !== side) } }))
    await f.fail("events:")
    for (const bad of [
      { ...side, port_guid: ports[0]!.port_guid },
      { ...side, execution_id: "stale" },
      { ...side, sample: side.sample.map(row => [{ ...row[0], value: "999" }, ...row.slice(1)]) },
    ]) {
      await Bun.write(f.eventsPath, events({ ...receipt, output: { ...receipt.output, ports: ports.map(p => p === side ? bad : p) } }))
      await f.fail("events:")
    }
  }
}, wave4.slice(1, 3))

testCases("accepts separate reads of the same completed execution", async f => {
  const { receipt, events } = f
  const [primary, ...sides] = receipt.output.ports
  const initial = events({ ...receipt, output: { ...receipt.output, ports: [primary] } })
  const read = (execution: string) => sides.map((port, i) => {
    const operation_id = `read-${port.port}`
    return event(3 + i, "read", { operation_id, source_operation_id: "apply", read: { ports: [port.port] },
      execution: execution === "exec" ? "existing" : "execute" }, { ...receipt, operation_id,
      execution: { status: "completed", execution_id: execution },
      output: { status: "complete", execution_id: execution, ports: [{ ...port, execution_id: execution }] },
    })
  })
  await Bun.write(f.eventsPath, [initial, ...read("exec")].join("\n"))
  expect(await f.validate()).toMatchObject({ verdict: "PASS" })
  await Bun.write(f.eventsPath, [initial, ...read("different-run")].join("\n"))
  await f.fail("events:")
}, [wave4[2]!])

testCases("applies the assigned real tolerance to native reads and exported results", async (f, id) => {
  const expected = id === "research-corranalysis-pairs" ? -1 : 19 / 7
  const column = id === "research-corranalysis-pairs" ? "Pirson" : "X"
  const { receipt, events } = f
  const patch = async (delta: number) => {
    const value = expected + delta
    const literal = expected === -1 ? "-1.0" : String(expected)
    await Bun.write(f.resultPath, f.oracle.replaceAll(literal, String(value)))
    const sample = f.port.sample.map(row => row.map((cell, index) =>
      f.port.schema[index]?.name === column && cell.value === expected ? { ...cell, value } : cell))
    await Bun.write(f.eventsPath, events({ ...receipt, output: { ...receipt.output,
      ports: [{ ...f.port, sample }, ...receipt.output.ports.slice(1)] } }))
  }
  const tolerance = id === "research-corranalysis-pairs" ? 1e-8 : 1e-10
  await patch(tolerance / 2)
  expect(await f.validate()).toMatchObject({ verdict: "PASS" })
  await patch(tolerance * 2)
  await f.fail("events:")
  await f.fail("result:")
}, wave4.slice(2))

testCases("rejects replaced LGD bytes and a missing sort read", async f => {
  await Bun.write(f.eventsPath, f.events().replace(lgdSha256, "0".repeat(64)))
  await f.fail("events:")
  await Bun.write(f.eventsPath, f.windowEvents())
  await f.fail("sorted read")
  await Bun.write(f.eventsPath, f.events())
  await Bun.write(path.join(f.taskDir, "inputs/source.lgd"), "different binary")
  await f.fail("LGD fixture digest")
}, [wave4[0]!])

test("runner and artifact validator reject an unknown node eval before dispatch or artifact access", async () => {
  const runDir = await mkdtemp(path.join(os.tmpdir(), "unknown-node-eval-"))
  try {
    const id = "unregistered-node-case"
    const taskDir = path.join(runDir, id)
    await cp(path.join(tasksDir, wave4[0]!), taskDir, { recursive: true })
    const taskFile = path.join(taskDir, "task.json")
    const task = await Bun.file(taskFile).json()
    await Bun.write(taskFile, JSON.stringify({ ...task, id }))
    expect(await validateNodeAttempt(taskDir, path.join(runDir, "absent"))).toEqual({ errors: [`unsupported node case: ${id}`], failures: [] })
    expect(await runNodeEvals(["--tasks", runDir, "--only", id], {
      EVAL_CLI_MODE: "fake", EVAL_AGENT_MODEL: "test/model", LOGINOM_DOCK_API_KEY: "test",
      EVAL_PROFILE_DIR: path.join(runDir, "profile"), EVAL_RESULTS_DIR: path.join(runDir, "results"),
    })).toMatchObject({
      code: 2, runDir: null, error: `unsupported node case: ${id}`,
    })
    await expect(readdir(path.join(runDir, "results"))).rejects.toMatchObject({ code: "ENOENT" })
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
})

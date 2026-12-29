import { expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { evalsRoot } from "../src/config"
import { nodeCaseChecks, validateNodeAttempt, validateNodeRun } from "../src/node-evals"
import { emptyResult } from "../src/run"
import { loadTasks } from "../src/task"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const cases = ["transform-colunion-named", "transform-enrich-composite", "transform-slidingwindow-diff", "transform-ungroupdata-null"]
const resultName = "fixture.result.csv"
const stages = ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" }))

test("the node-eval collection loads each new code-only case", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of cases) expect(tasks.some(task => task.id === id)).toBe(true)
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
const formats = 'CodePage="65001" DelimiterChar="," DecimalSeparator="." ValueNull="?"'
const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", boolean: "dtBoolean", datetime: "dtDateTime", string: "dtString" }

function configuration(id: string) {
  switch (id) {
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
  if (name === "Code" && id === "transform-enrich-composite") return "integer"
  if (["Name", "RefName", "Code", "MainCode", "AttachedCode", "Zone", "Group", "Item"].includes(name)) return "string"
  return ["Amount", "Rate", "Total", "Total_Rounded", "Share", "OutputValue"].includes(name) ? "real" : "integer"
}

function event(index: number, tool: string, input: unknown, output: unknown) {
  return JSON.stringify({ type: "tool_use", sessionID: session, part: { type: "tool", id: String(index), tool: "loginom_dock_node_" + tool,
    state: { status: "completed", input, output: JSON.stringify(output), time: { start: index * 2, end: index * 2 + 1 } } } })
}

async function fixture(id: string, runDir: string) {
  const casesDir = path.join(runDir, "cases")
  const taskDir = path.join(casesDir, id)
  await cp(path.join(tasksDir, id), taskDir, { recursive: true })
  const { required_type_fragments: [source, target], path: { to: exporter }, inputs } = await Bun.file(path.join(taskDir, "acceptance.json")).json()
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

  const config = configuration(id)
  const [names, ...rows] = oracle.trimEnd().split("\n")
  const finalSchema = names!.split(",").map((name, index) => ({ index, name,
    label: composite && name === "RefName" ? "LookupName" : name,
    type: fieldType(name, id) }))
  const schema = diff ? finalSchema.slice(0, -1) : finalSchema
  const sample = rows.map(row => row.split(",").map((raw, i) => {
    const type = finalSchema[i]!.type
    const value = raw === "?" ? null : type === "boolean" ? raw === "True" : type === "real" ? Number(raw) : raw
    return { type, value, is_null: value === null }
  }))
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
  const request = { operation_id: "apply", document_id: node.document_id, workflow_ref: { workflow_id: node.workflow_id },
    target: { kind: "new", type: config.type }, mode: config.mode, finish: "execute", read: { ports: [0] } }
  const receipt = { operation_id: "apply", node, status: "SUCCEEDED", state: "settled", cleanup_complete: true,
    configuration: { status: "applied", readback }, execution: { status: "completed", execution_id: "exec" },
    output: { status: "complete", execution_id: "exec", ports: [port] } }
  const eventsPath = path.join(attemptDir, "events.jsonl")
  const calcRequest = { ...request, operation_id: "calc", target: { kind: "new", type: "transform.calculator" }, mode: "expression" }
  const calcReceipt = { ...receipt, node: calcNode, operation_id: "calc",
    configuration: { status: "applied", readback: { ...readback, node: calcNode, kind: "calculator", mode: "expression",
      expressions: [{ name: "Diff", type: "integer", formula: "Value - Value_H_1", replace: false, intermediate: false }],
      output_mapping: { port: 0, fields: finalSchema.map(f => ({ ...f, source_name: f.name, excluded: false })) } } },
    execution: { status: "completed", execution_id: "calc-exec" },
    output: { status: "complete", execution_id: "calc-exec", ports: [{ ...port, schema: finalSchema, sample, execution_id: "calc-exec" }] },
  }
  const windowEvents = (output: unknown = receipt) => [event(1, "apply", request, { operation_id: "apply", state: "running" }),
    event(2, "wait", { operation_id: "apply" }, output)].join("\n")
  const events = (output: unknown = receipt, calculation: unknown = calcReceipt) =>
    windowEvents(output) + (diff ? "\n" + event(3, "apply", calcRequest, calculation) : "")
  await Bun.write(eventsPath, events())

  const filenames: string[] = inputs.suffixes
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
    targetInputs, ["DataSource"], config.engine, "", socket(schema))
  const helper = diff ? "calculator" : composite ? "sort" : undefined
  const helperNode = diff ? fixtureNode("calculator", "TBGCalcData", ["DataSource", "Variables"], ["DataSource"], "",
    '<Expressions><Item Name="Diff" DataType="dtInteger" Expression="Value - Value_H_1"/></Expressions>', socket(finalSchema))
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

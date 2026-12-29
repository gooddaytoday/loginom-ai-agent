import { expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { evalsRoot } from "../src/config"
import { validateNodeAttempt, validateNodeRun } from "../src/node-evals"
import { emptyResult } from "../src/run"
import { loadTasks } from "../src/task"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const cases = ["sliding-window-lag", "col-union-positional", "enrich-data-left", "variables-to-table-columns"]
const resultName = "fixture.result.csv"
const stages = ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" }))

test("the node-eval collection also loads all four code-only cases", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of cases) expect(tasks.some(task => task.id === id)).toBe(true)
})

test.each(cases)("%s oracle reproduces the recorded CSV and input provenance", async id => {
  const taskDir = path.join(tasksDir, id)
  const program = Bun.spawn(["python3", "oracle.py"], { cwd: taskDir, stdout: "pipe" })
  const output = await new Response(program.stdout).text()
  expect(await program.exited).toBe(0)
  expect(output).toBe(await Bun.file(path.join(taskDir, "oracle.csv")).text())
  const { sha256, input_sources } = await Bun.file(path.join(taskDir, "oracle-provenance.json")).json()
  for (const [file, hash] of Object.entries(sha256)) {
    const bytes = await Bun.file(path.join(taskDir, file)).bytes()
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(hash as string)
  }
  for (const [file, source] of Object.entries(input_sources)) {
    expect(await Bun.file(path.join(taskDir, file)).bytes()).toEqual(await Bun.file(path.join(evalsRoot, "..", source as string)).bytes())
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

const session = "wave1-session"
const node = { document_id: "document", workflow_id: "workflow", node_id: "target" }
const variableSource = { ...node, node_id: "source0" }
const formats = 'CodePage="65001" DelimiterChar="," DecimalSeparator="." ValueNull="?"'
const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", boolean: "dtBoolean", datetime: "dtDateTime", string: "dtString" }

function configuration(id: string) {
  switch (id) {
    case "sliding-window-lag":
      return { type: "transform.sliding_window", mode: "lag", engine: 'IncompleteRecordsProcessing="irpDeleteAll"',
        readback: { kind: "sliding_window", incomplete_records: "drop_all_incomplete", output_port: 0,
          windows: [{ field: "Month", history: 0, horizon: 0 }, { field: "Sales", history: 3, horizon: 1 }, { field: "Price", history: 1, horizon: 0 }] },
        wrong: { incomplete_records: "drop_added" } }
    case "col-union-positional":
      return { type: "transform.col_union_data", mode: "positional", engine: 'TailsAlignType="tatMax" RowsPaddingType="rptRepeat"',
        readback: { kind: "col_union", settings: { row_count: "maximum", padding: "repeat" } },
        wrong: { settings: { row_count: "maximum", padding: "last" } } }
    case "enrich-data-left":
      return { type: "transform.enrich_data", mode: "left", engine: 'UsePrefixes="true" NamePrefix="Ref"',
        readback: { kind: "enrich", prefixes: { enabled: true, name: "Ref", label: "Ref" },
          tables: [{ port: 1, native_index: 1, keys: [{ main: "Key", lookup: "Key" }] }] },
        wrong: { tables: [{ port: 1, native_index: 1, keys: [{ main: "RowID", lookup: "Key" }] }] } }
    default:
      return { type: "variables.to_table", mode: "columns", engine: 'ResultTableKind="vdtrColumns"',
        readback: { kind: "variables_to_table", variable_input: { kind: "variables", source: variableSource, output: 0, input: 0, source_port_guid: "0", target_port_guid: "0" } },
        wrong: { mode: "rows" } }
  }
}

function fieldType(name: string) {
  if (["Month", "Name", "RefName", "Note", "Code", "MainCode", "AttachedCode"].includes(name)) return "string"
  return ["Amount", "Price", "Price_H_1", "Rate", "RefRate"].includes(name) ? "real" : "integer"
}

function event(index: number, tool: string, input: unknown, output: unknown) {
  return JSON.stringify({ type: "tool_use", sessionID: session, part: { type: "tool", id: String(index), tool: "loginom_dock_node_" + tool,
    state: { status: "completed", input, output: JSON.stringify(output), time: { start: index * 2, end: index * 2 + 1 } } } })
}

async function fixture(id: string, runDir: string) {
  const casesDir = path.join(runDir, "cases")
  const taskDir = path.join(casesDir, id)
  await cp(path.join(tasksDir, id), taskDir, { recursive: true })
  const { required_type_fragments: [source, target, exporter], inputs } = await Bun.file(path.join(taskDir, "acceptance.json")).json()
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

  const config = configuration(id)
  const variables: { name: string; label: string; type: string }[] = inputs ? [] :
    await Bun.file(path.join(taskDir, "data/variables.json")).json()
  const [names, ...rows] = oracle.trimEnd().split("\n")
  const schema = names!.split(",").map((name, index) => ({ index, name,
    label: variables[index]?.label ?? name, type: variables[index]?.type ?? fieldType(name) }))
  const sample = rows.map(row => row.split(",").map((raw, i) => {
    const type = schema[i]!.type
    const value = raw === "?" ? null : type === "boolean" ? raw === "True" : type === "real" ? Number(raw) : raw
    return { type, value, is_null: value === null }
  }))
  const fields = schema.map(field => {
    const [source_field, side, n] = field.name.split("_")
    const origin = config.mode === "lag" ? { source_field, offset: side ? Number(n) * (side === "H" ? -1 : 1) : 0 } : { source_name: field.name }
    return { ...field, ...origin, excluded: false }
  })
  const readback = { node, mode: config.mode, scope: "observed_before_verified_finish", values_are: "observed_ui_values", ...config.readback,
    ...(config.mode === "lag" ? { fields } : { output_mapping: { port: 0, fields } }) }
  const port = { port: 0, port_guid: "0", fresh: true, execution_id: "exec", schema, sample, row_count: rows.length,
    sample_rows: rows.length, sample_complete: true, precision: { numbers_verified: true, limitations: [] } }
  const request = { operation_id: "apply", document_id: node.document_id, workflow_ref: { workflow_id: node.workflow_id },
    target: { kind: "new", type: config.type }, mode: config.mode, finish: "execute", read: { ports: [0] } }
  const receipt = { operation_id: "apply", node, status: "SUCCEEDED", state: "settled", cleanup_complete: true,
    configuration: { status: "applied", readback }, execution: { status: "completed", execution_id: "exec" },
    output: { status: "complete", execution_id: "exec", ports: [port] } }
  const eventsPath = path.join(attemptDir, "events.jsonl")
  const events = (output: unknown = receipt) => [event(1, "apply", request, { operation_id: "apply", state: "running" }),
    event(2, "wait", { operation_id: "apply" }, output)].join("\n")
  await Bun.write(eventsPath, events())

  const filenames: string[] = inputs?.suffixes ?? []
  const columns = (fields: { name: string; type: string; label?: string }[]) => fields.map(f =>
    `<Item Name="${f.name}" DisplayName="${f.label ?? f.name}" DataType="${xmlTypes[f.type]}" UsageType="utActive"/>`).join("")
  const calculator = path.join(evalsRoot, "../docs/node-development/nodes/variables-vartodata/fixtures/source.lgp")
  const sources = filenames.length ? await Promise.all(filenames.map(async (file, i) => {
    const header = (await Bun.file(path.join(taskDir, "data", file)).text()).split("\n")[0]!
    return fixtureNode(`source${i}`, source, [], ["DataSet"], `FileName="/user/upload-${file}" ${formats}`,
      `<ColumnDefs>${columns(header.split(",").map(name => ({ name, type: fieldType(name) })))}</ColumnDefs>`)
  })) : [fixtureNode("source0", source, [], ["Variables"], "",
    await Bun.$`unzip -p ${calculator} Unit_0/Unit.xml | xmllint --nonet --xpath '//Engine/Expressions' -`.text())]
  const targetInputs = sources.map(() => filenames.length ? "DataSource" : "Variables")
  const native = fixtureNode("target", target.startsWith("TBGColUnion") ? target + "Engine" : target, targetInputs, ["DataSource"], config.engine, "",
    `<OutputSockets><Item Name="DataSource"><Socket><DataSource><ColumnDefs>${columns(schema)}</ColumnDefs></DataSource></Socket></Item></OutputSockets>`)
  const output = fixtureNode("export", exporter, ["DataSource"], [], `FileName="/user/${resultName}" ${formats} CaptionType="ctUseColumnNames"`)
  const sourceLinks = sources.map((_, i) => fixtureLink(`source${i}`, "target", i))
  const exportLink = fixtureLink("target", "export")
  const nodes = [...sources, native, output].join("")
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
  return { taskDir, attemptDir, cleanupPath, result, cleanup, resultPath, oracleFile, oracle, nodes, links, pack, validate, fail,
    target, filenames, exportLink, sourceLinks, config, eventsPath, receipt, events, port }
}

function testCases(title: string, check: (f: Awaited<ReturnType<typeof fixture>>, id: string) => Promise<void>) {
  test.each(cases)("%s " + title, async id => {
    const runDir = await mkdtemp(path.join(os.tmpdir(), "wave1-node-evals-"))
    try {
      await check(await fixture(id, runDir), id)
    } finally {
      await rm(runDir, { recursive: true, force: true })
    }
  })
}

testCases("validates a saved graph and rejects wrong evidence", async f => {
  const { taskDir, attemptDir, cleanupPath, cleanup, resultPath, oracleFile, oracle, nodes, links, pack, validate, fail,
    target, filenames, exportLink, sourceLinks } = f
  expect(await validate()).toMatchObject({ verdict: "PASS", errors: [], failures: [] })
  expect(await validateNodeAttempt(taskDir, attemptDir)).toEqual({ errors: [], failures: [] })

  const [header, firstRow, ...rest] = oracle.trimEnd().split("\n") as [string, string, ...string[]]
  for (const csv of [
    [header, firstRow.replace(/^[^,]*/, "wrong"), ...rest].join("\n") + "\n",
    oracle + firstRow + "\n",
    [header, ...rest].join("\n") + "\n",
  ]) {
    await Bun.write(resultPath, csv)
    await fail("result:")
  }
  await Bun.write(resultPath, oracle)
  await Bun.write(oracleFile, oracle + firstRow + "\n")
  await fail("result:")
  await Bun.write(oracleFile, oracle)

  await pack(nodes.replace(new RegExp(`xsi:type="${target}[^"]*"`), 'xsi:type="TBGManualTable"'))
  await fail(target)
  await pack(nodes, [exportLink, ...sourceLinks.slice(1)].join(""))
  await fail("graph:")
  await pack(nodes, links.replace('PortGuid="0"', 'PortGuid="missing"'))
  await fail("graph:")

  if (filenames.length) {
    await pack(nodes.replace(filenames[0]!, "wrong.csv"))
    await fail("inputs:")
    await pack(nodes, [...sourceLinks, fixtureLink("source0", "export")].join(""))
    await fail("graph:")
  }
  await pack(nodes + fixtureNode("handmade", "TBGManualTable", [], ["DataSet"]))
  await fail("TBGManualTable")

  await pack()
  await Bun.write(cleanupPath, JSON.stringify({ ...cleanup, result: { status: "failed" } }))
  expect(await validate()).toMatchObject({ verdict: "ERROR", errors: [expect.stringContaining("cleanup")] })
  expect(await validateNodeAttempt(taskDir, attemptDir)).toMatchObject({ errors: [expect.stringContaining("cleanup")] })
})

testCases("rejects empty or unrelated Engine settings", async f => {
  for (const settings of ["", 'Unrelated="true"']) {
    await f.pack(f.nodes.replace(f.config.engine, settings))
    await f.fail("engine:")
  }
})

testCases("rejects missing, malformed or foreign execution events", async f => {
  await rm(f.eventsPath)
  await f.fail("events:")
  expect((await validateNodeAttempt(f.taskDir, f.attemptDir)).failures.join(" ")).toContain("events:")
  for (const data of ["", "{", f.events().replaceAll(session, "other")]) {
    await Bun.write(f.eventsPath, data)
    await f.fail("events:")
  }
})

testCases("requires a nonblank attempt session", async f => {
  for (const session_id of [null, "", "   "]) {
    await Bun.write(path.join(f.attemptDir, "result.json"), JSON.stringify({ ...f.result, session_id }))
    await f.fail("session_id")
    expect((await validateNodeAttempt(f.taskDir, f.attemptDir)).failures.join(" ")).toContain("session_id")
  }
})

testCases("requires the graph run check", async f => {
  const file = path.join(f.taskDir, "task.json")
  const task = await Bun.file(file).json()
  task.checklist[0].requires_run = false
  await Bun.write(file, JSON.stringify(task))
  await f.fail("requires_run")
})

testCases("requires the observed native settings of this node", async f => {
  const { receipt, events, config } = f
  const readback = { ...receipt.configuration.readback, ...config.wrong }
  await Bun.write(f.eventsPath, events({ ...receipt, configuration: { status: "applied", readback } }))
  await f.fail("events:")
  await Bun.write(f.eventsPath, events({ ...receipt, node: { ...node, node_id: "different" } }))
  await f.fail("events:")
  await Bun.write(f.eventsPath, events({ ...receipt, execution: { ...receipt.execution, status: "pending" } }))
  await f.fail("events:")
  await Bun.write(f.eventsPath, events({ ...receipt, configuration: { status: "applied", readback: { ...receipt.configuration.readback, values_are: "requested" } } }))
  await f.fail("events:")
})

testCases("rejects stale, incomplete and inconsistent typed results", async f => {
  const { port, receipt } = f
  for (const mutation of [
    { fresh: false }, { execution_id: "stale" }, { sample_complete: false }, { sample_rows: 0 },
    { precision: { numbers_verified: false } }, { precision: { numbers_verified: true, limitations: ["numeric_display_precision"] } },
    { row_count: port.row_count + 1 }, { sample: port.sample.slice(1) },
    { schema: port.schema.map(s => ({ ...s, type: "boolean" })) },
    { sample: port.sample.map(row => row.map(c => ({ ...c, value: "wrong" }))) },
  ]) {
    await Bun.write(f.eventsPath, f.events({ ...receipt, output: { ...receipt.output, ports: [{ ...port, ...mutation }] } }))
    await f.fail("events:")
  }
})

testCases("only the variables case fixes the CSV column order", async (f, id) => {
  const reversed = f.oracle.trimEnd().split("\n").map(row => row.split(",").reverse().join(",")).join("\n") + "\n"
  await Bun.write(f.resultPath, reversed)
  if (id === "variables-to-table-columns") {
    await f.fail("result:")
    await Bun.write(f.resultPath, '\uFEFF"A","B",Text,Moment,Missing,Rate,Empty,Zero\r\n' + f.oracle.split("\n")[1] + "\r\n")
    expect((await f.validate()).verdict).toBe("PASS")
    return
  }
  expect((await f.validate()).verdict).toBe("PASS")
})

testCases("checks persisted field types and variable labels", async (f, id) => {
  await f.pack(f.nodes.replace('DataType="dtInteger"', 'DataType="dtFloat"'))
  await f.fail("engine:")
  if (id === "variables-to-table-columns") {
    await f.pack(f.nodes.replace('Expression="7"', 'Expression=""'))
    await f.fail("engine:")
    await f.pack(f.nodes.replaceAll("Количество", "Чужая метка"))
    await f.fail("engine:")
    await f.pack()
    const { port, receipt } = f
    for (const schema of [port.schema.toReversed(), port.schema.map(field => ({ ...field, label: field.name }))]) {
      await Bun.write(f.eventsPath, f.events({ ...receipt, output: { ...receipt.output, ports: [{ ...port, schema }] } }))
      await f.fail("events:")
    }
  }
})

testCases("binds a later full read to the executed operation and its port", async f => {
  const partial = { ...f.receipt, output: { ...f.receipt.output, status: "partial", ports: [{ ...f.port, sample_complete: false }] } }
  const input = { operation_id: "read", source_operation_id: "apply", read: { ports: [0] } }
  const output = { ...f.receipt, operation_id: "read", configuration: { status: "not_requested" } }
  const save = (source_operation_id: string, port = f.port) => Bun.write(f.eventsPath,
    f.events(partial) + "\n" + event(3, "read", { ...input, source_operation_id }, { ...output, output: { ...output.output, ports: [port] } }))
  await save("apply")
  expect((await f.validate()).verdict).toBe("PASS")
  await save("other")
  await f.fail("events:")
  await save("apply", { ...f.port, port_guid: "other" })
  await f.fail("events:")
})

testCases("rejects contradictory native output metadata", async f => {
  const { receipt, events } = f
  const rb = receipt.configuration.readback
  const readback = "output_mapping" in rb ? { ...rb, output_mapping: { ...rb.output_mapping, port: 1 } } : { ...rb, output_port: 1 }
  await Bun.write(f.eventsPath, events({ ...receipt, configuration: { status: "applied", readback } }))
  await f.fail("events:")
  await Bun.write(f.eventsPath, events())
  await f.pack(f.nodes.replace(/(<OutputSockets>.*?)DisplayName="[^"]+"/, '$1DisplayName="incorrect"'))
  await f.fail(f.config.mode === "columns" ? "engine:" : "events:")
})

testCases("requires the same source ports and input order", async (f, id) => {
  if (f.filenames.length === 2) {
    await f.pack(f.nodes, f.links.replace("source0", "tmp").replace("source1", "source0").replace("tmp", "source1"))
    await f.fail("graph:")
  } else if (id === "variables-to-table-columns") {
    const readback = { ...f.receipt.configuration.readback, variable_input: { ...f.config.readback.variable_input, source_port_guid: "other" } }
    await Bun.write(f.eventsPath, f.events({ ...f.receipt, configuration: { status: "applied", readback } }))
    await f.fail("events:")
  } else {
    const readback = { ...f.receipt.configuration.readback, windows: f.config.readback.windows?.map(w => ({ ...w, horizon: 0 })) }
    await Bun.write(f.eventsPath, f.events({ ...f.receipt, configuration: { status: "applied", readback } }))
    await f.fail("events:")
    const rb = f.receipt.configuration.readback
    if (!("fields" in rb)) throw Error("missing lag fields")
    const fields = rb.fields.map(field => field.name === "Sales_H_3" ? { ...field, offset: -1 } : field)
    await Bun.write(f.eventsPath, f.events({ ...f.receipt, configuration: { status: "applied", readback: { ...rb, fields } } }))
    await f.fail("events:")
  }
})

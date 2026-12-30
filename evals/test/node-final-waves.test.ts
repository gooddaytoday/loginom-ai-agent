import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { agentCommand } from "../src/cli"
import { evalsRoot, loadConfig } from "../src/config"
import { nodeCaseChecks, validateNodeAttempt } from "../src/node-evals"
import { parseCsv } from "../src/oracle"
import { afterAttempt, runAttempt } from "../src/run"
import { loadTasks } from "../src/task"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const warehouse = "imports-warehouse-schema"
const finalCases = [
  "datamining-assnrules-basket", "datamining-clustering-kmeans", "datamining-logregression-fit", "research-factoranalysis-pca",
  "research-duplicates-detect", "transform-calculator-formula", "transform-grouping-agg", "transform-join-left",
  "preprocessing-missingvalues-impute", "transform-datetime-parts", "transform-rowfilter-range", "transform-union-stack",
  "transform-collapse-metrics", "transform-fieldparams-cast", "transform-replacement-map", "transform-sorting-multi",
  "exports-text-formatted", "imports-text-delimited", "integration-restrequest-local", warehouse,
]

async function attempt(id: string, exercise: (task: string, dir: string) => Promise<void>, packagePath: string | null = null) {
  const dir = await mkdtemp(path.join(tmpdir(), "node-final-waves-"))
  try {
    await Bun.write(path.join(dir, "result.json"), JSON.stringify({
      task_id: id, attempt: 1, status: "completed", session_id: id === warehouse ? null : "offline", package_path: packagePath,
      judge_status: "skipped", pass: null, score: null, environment_cleanup: { status: "confirmed" },
    }))
    await Bun.write(path.join(dir, "cleanup.json"), JSON.stringify({
      result: { status: "confirmed" }, processes: { status: "confirmed" },
      stages: ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" })),
    }))
    await exercise(path.join(tasksDir, id), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("all 20 audited tasks load and route to the node validator", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of finalCases) {
    expect(tasks.find(task => task.id === id)?.oracle).toBe("oracle.csv")
    expect(nodeCaseChecks(id)).toEqual(["graph", "result"])
  }
})

test.each(finalCases.filter(id => id !== warehouse))("%s rejects a CSV without a saved native package",
  id => attempt(id, async (task, dir) => {
    await Bun.write(path.join(dir, "artifact/results/copy.result.csv"), Bun.file(path.join(task, "oracle.csv")))
    expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: ["missing artifact/package.lgp"] })
  }))

const tablePackage = "/user/table.lgp"
const tableResult = "/user/table.result.csv"
const tableCsvSettings = 'CodePage="65001" DelimiterChar=","'
const xmlTypes = { integer: "dtInteger", real: "dtFloat", datetime: "dtDateTime", string: "dtString" }

type TableStage = {
  type: string
  mode: string
  settings: object
  component: string
  attributes?: string
}

async function nativeTableAttempt(task: string, dir: string, input: {
  file: string
  fields: Record<string, keyof typeof xmlTypes>
  nullMarker?: string
}, fields: Record<string, keyof typeof xmlTypes>, stages: TableStage[], datetimeValue = (value: string) => value) {
  const artifact = path.join(dir, "artifact")
  const sourcePath = `/user/${input.file}`, marker = input.nullMarker ?? "?"
  const csvSettings = `${tableCsvSettings} ValueNull="${marker}"`
  const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
  const parsed = parseCsv(oracle, ",")
  if ("error" in parsed) throw Error(parsed.error)
  const [names, ...rows] = parsed.rows
  const schema = names!.map((name, index) => ({ index, name, type: fields[name]! }))
  const columns = Object.entries(input.fields).map(([name, type]) =>
    `<Item Name="${name}" DataType="${xmlTypes[type]}" UsageType="utActive"/>`).join("")
  const sample = rows.map(row => row.map((text, i) => {
    const { type } = schema[i]!
    return { type, is_null: text === marker, value: text === marker ? null :
      type === "datetime" ? datetimeValue(text) : type === "string" ? text : Number(text) }
  }))
  const identity = (node_id: string) => ({ document_id: "document", workflow_id: "workflow", node_id })
  const source = { kind: "verified_delivery", upload_operation_id: "upload", artifact_id: input.file }
  const fileProof = (data: Uint8Array) => ({ bytes: data.length, sha256: new Bun.CryptoHasher("sha256").update(data).digest("hex") })
  const event = (index: number, tool: string, input: object, output: object) => JSON.stringify({
    type: "tool_use", sessionID: "offline", part: { type: "tool", id: String(index), tool: `loginom_dock_${tool}`,
      state: { status: "completed", input, output, time: { start: 2 * index, end: 2 * index + 1 } } },
  })
  const apply = (index: number, id: string, type: string, mode: string, settings: object, options: {
    upstream?: string; parameters?: object; output?: object
  } = {}) => {
    const node = identity(id), operation_id = `operation-${id}`, execution_id = `execution-${id}`
    return event(index, "node_apply", {
      operation_id, document_id: node.document_id, workflow_ref: { workflow_id: node.workflow_id },
      target: { kind: "new", type }, mode, finish: "execute", read: { ports: id === readNode ? [0] : [] },
      inputs: options.upstream ? [{ source: identity(options.upstream), input: 0, output: 0 }] : [],
      parameters: options.parameters ?? {},
    }, {
      operation_id, node, status: "SUCCEEDED", state: "settled", cleanup_complete: true,
      configuration: { status: "applied", readback: { node,
        scope: "observed_before_verified_finish", values_are: "observed_ui_values", ...settings } },
      execution: { status: "completed", execution_id }, output: { status: "complete", execution_id, ...options.output },
    })
  }
  const stageIds = stages.map((_, i) => `stage-${i}`)
  const route = ["source", ...stageIds, "export"]
  const readNode = stageIds.at(-1)!
  const events = [
    event(0, "artifact_deliver", { operation_id: "delivery", artifact_id: source.artifact_id }, {
      operation_id: "delivery", state: "settled", outcome: {
        status: "SUCCEEDED", destination: sourcePath, upload_operation_id: source.upload_operation_id,
        cleanup_complete: true, upload_completion_verified: true, ...fileProof(await Bun.file(path.join(task, "inputs", input.file)).bytes()),
      },
    }),
    apply(1, "source", "imports.text", "delimited", {
      kind: "text_import", source: { source_path: sourcePath, first_line_as_title: true },
      format: { delimiter: ",", decimal_separator: ".", text_qualifier: '"', null_marker: marker },
    }, { parameters: { source } }),
    ...stages.map((stage, i) => apply(i + 2, stageIds[i]!, stage.type, stage.mode, stage.settings, {
      upstream: route[i],
      ...(stageIds[i] === readNode && { output: { ports: [{
        port: 0, port_guid: `${readNode}-out`, execution_id: `execution-${readNode}`, fresh: true, precision: { numbers_verified: true },
        schema, sample, sample_complete: true, row_count: sample.length, sample_rows: sample.length,
      }] } }),
    })),
    apply(stages.length + 2, "export", "exports.text", "delimited", { kind: "text_export", destination: tableResult },
      { upstream: readNode, output: { file_artifacts: [{ destination: tableResult, execution_id: "execution-export",
        freshness_basis: "native_absence_check_and_completed_execution", ...fileProof(new TextEncoder().encode(oracle)) }] } }),
  ]
  await Bun.write(path.join(dir, "events.jsonl"), events.join("\n"))
  await Bun.write(path.join(artifact, "results", path.basename(tableResult)), oracle)
  const node = (id: string, component: string, attributes = "") => `<Item Guid="${id}" ${attributes}>
    <InputPorts><Item Name="DataSource" Guid="${id}-in"/></InputPorts>
    <OutputPorts><Item Name="DataSource" Guid="${id}-out"/></OutputPorts>
    <Component>${component}</Component></Item>`
  const link = (from: string, to: string) => `<Item><SourcePort NodeGuid="${from}" PortGuid="${from}-out"/>
    <TargetPort NodeGuid="${to}" PortGuid="${to}-in"/></Item>`
  const xml = `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow><Nodes>
      ${node("source", `<Engine xsi:type="TBGImportTextFile" FileName="${sourcePath}" ${csvSettings}>
        <ColumnDefs>${columns}</ColumnDefs></Engine>`)}
      ${stages.map((stage, i) => node(stageIds[i]!, stage.component, stage.attributes)).join("")}
      ${node("export", `<Engine xsi:type="TBGExportTextFile" FileName="${tableResult}" CaptionType="ctUseColumnNames" ${csvSettings}/>`)}
      </Nodes><Links>${route.slice(1).map((id, i) => link(route[i]!, id)).join("")}</Links></WorkFlow></Unit>`
  return async (mutate = (saved: string) => saved) => {
    const unit = "Unit_0/Unit.xml"
    const unpacked = path.join(artifact, "unpacked", unit)
    await Bun.write(unpacked, mutate(xml))
    const zip = Bun.spawnSync(["python3", "-B", "-c",
      "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as package: package.write(sys.argv[2], sys.argv[3])",
      path.join(artifact, "package.lgp"), unpacked, unit])
    if (zip.exitCode !== 0) throw Error(zip.stderr.toString())
    return validateNodeAttempt(task, dir)
  }
}

test("calculator checks saved Replaced and Intermediate flags independently of readback", () =>
  attempt("transform-calculator-formula", async (task, dir) => {
    const formula = "Qty * UnitPrice - Discount"
    const fields = { LineId: "integer", Qty: "integer", UnitPrice: "real", Discount: "real" } as const
    const formulaItem = `<Item Name="NetAmount" DataType="dtFloat" Expression="${formula}"/>`
    const validate = await nativeTableAttempt(task, dir, { file: "lines.csv", fields }, { ...fields, NetAmount: "real" }, [{
      type: "transform.calculator", mode: "expression",
      settings: { kind: "calculator", expressions: [{ name: "NetAmount", type: "real", formula, replace: false, intermediate: false }] },
      component: `<Engine xsi:type="TBGCalcData"><Expressions>${formulaItem}</Expressions></Engine>`,
    }])
    const results = []
    for (const flags of ["", ' Replaced="false" Intermediate="false"', ' Replaced="true"', ' Intermediate="true"']) {
      results.push(await validate(xml => xml.replace(formulaItem, formulaItem.replace("/>", `${flags}/>`))))
    }
    const rejected = { errors: [], failures: ["events/XML: case settings or required execution sequence differ"] }
    expect(results).toEqual([{ errors: [], failures: [] }, { errors: [], failures: [] }, rejected, rejected])
  }, tablePackage),
)

test.each([
  [".000", []],
  [".250", ["events: complete, ordered native read on the saved output port required"]],
  ["wrong time", ["events: complete, ordered native read on the saved output port required"]],
] as const)("datetime validates native timestamps with %s", (suffix, failures) =>
  attempt("transform-datetime-parts", async (task, dir) => {
    const first = (func: number) => ({ func, iso: false, first: true })
    const validate = await nativeTableAttempt(task, dir, {
      file: "intervals.csv", fields: { EventID: "integer", StartAt: "datetime", EndAt: "datetime" },
    }, {
      EventID: "integer", StartDay: "datetime", EndDay: "datetime", Year: "integer", Month: "integer",
      Day: "integer", Hour: "integer", DayDelta: "integer",
    }, [{
      type: "transform.date_time", mode: "calendar",
      settings: { kind: "date_time", fields: [
        { name: "StartAt", matrix: [...[4, 6, 10, 12].map(func => ({ func, iso: false, number: true })), first(16)] },
        { name: "EndAt", matrix: [first(16)] },
      ] },
      component: '<Engine xsi:type="TBGDateReformEngine"/>',
      attributes: 'VendorGuid="d21f2169-20c2-4ca3-85e3-5279e52aeebc"',
    }, {
      type: "transform.calculator", mode: "expression",
      settings: { kind: "calculator", expressions: [
        { name: "DayDelta", type: "integer", formula: "EndDay - StartDay", replace: false, intermediate: false },
      ] },
      component: '<Engine xsi:type="TBGCalcData"/>',
    }], value => {
      const iso = value.replace(" ", "T")
      if (value !== "2024-02-28 00:00:00") return `${iso}.000`
      return suffix === "wrong time" ? "2024-02-28T00:00:01.000" : `${iso}${suffix}`
    })
    expect(await validate()).toEqual({ errors: [], failures: [...failures] })
  }, tablePackage))

test("grouping checks saved roles, aggregate functions and sorting independently of readback", () =>
  attempt("transform-grouping-agg", async (task, dir) => {
    const fields = { Region: "string", Amount: "integer" } as const
    const groupingColumns = `<InputSockets><Item Name="DataSource"><Socket><DataSource><ColumnDefs>
      <Item Name="Region" InputColumnInfoName="Region" DataType="dtString" UsageType="utGroup">
        <Extensions><Item Guid="grouping"><Extension xsi:type="TBGGroupDataColumnDefExtension" Order="0"/></Item></Extensions>
      </Item>
      <Item Name="Amount" InputColumnInfoName="Amount" DataType="dtInteger" UsageType="utValue">
        <Extensions><Item Guid="grouping"><Extension xsi:type="TBGGroupDataColumnDefExtension"
          GroupFunctions="gdSum gdCount gdMin gdMax gdAvg" Order="0"/></Item></Extensions>
      </Item>
    </ColumnDefs></DataSource></Socket></Item></InputSockets>`
    const validate = await nativeTableAttempt(task, dir, { file: "amounts.csv", fields, nullMarker: "NULL" }, {
      Region: "string", RowCount: "integer", Total: "real", MinAmount: "integer", MaxAmount: "integer", MeanAmount: "real",
    }, [{
      type: "transform.group_data", mode: "aggregate",
      settings: { kind: "grouping", group_by: [{ name: "Region" }], measures: [{ name: "Amount", functions: 31 }],
        options: { pedSortResult: { value: true } } },
      component: `<Engine xsi:type="TBGGroupDataEngine" DimValuesCached="true" SortedResult="true"/>${groupingColumns}`,
    }])
    const results = [await validate()]
    for (const [find, replacement] of [
      [groupingColumns, ""],
      ['InputColumnInfoName="Region"', 'InputColumnInfoName="WrongRegion"'],
      ['UsageType="utGroup"', 'UsageType="utUnused"'],
      ['GroupFunctions="gdSum gdCount gdMin gdMax gdAvg"', 'GroupFunctions="gdSum gdCount"'],
      ['SortedResult="true"', 'SortedResult="false"'],
    ] as const) {
      results.push(await validate(xml => xml.replace(find, replacement)))
    }
    const rejected = { errors: [], failures: ["events/XML: case settings or required execution sequence differ"] }
    expect(results).toEqual([{ errors: [], failures: [] }, rejected, rejected, rejected, rejected, rejected])
  }, tablePackage))

async function warehouseRequest(task: string) {
  const fixture = await Bun.file(path.join(task, "inputs/warehouse.json")).json()
  return {
    target: { kind: "new", type: "imports.warehouse" }, mode: "process", finish: "execute",
    read: { ports: [0] }, inputs: [], mappings: [],
    parameters: { warehouse: {
      connection_id: fixture.connection_id, object_id: fixture.object_id,
      fields: [{ field: "Item>SKU" }, { field: "Volume", aggregations: ["sum", "count"] }],
      output_columns: [
        { source_field: "Volume", aggregation: "count", name: "RecordCount", label: "Записей" },
        { source_field: "Item>SKU", name: "ItemSKU", label: "Код товара" },
        { source_field: "Volume", aggregation: "sum", name: "VolumeSum", label: "Объём" },
      ],
    } },
  }
}

test("Warehouse validates the exact offline request and result without an LGP or session", () => attempt(warehouse, async (task, dir) => {
  const request = await warehouseRequest(task)
  const csv = path.join(dir, "artifact/results", warehouse + ".result.csv")
  const oracle = await Bun.file(path.join(task, "oracle.csv")).text()
  const requestPath = path.join(dir, "artifact/results/warehouse-request.json")
  await Bun.write(csv, oracle)
  await Bun.write(requestPath, JSON.stringify(request))
  expect(await validateNodeAttempt(task, dir)).toEqual({ errors: [], failures: [] })

  for (const mutate of [
    (value: typeof request) => value.parameters.warehouse.output_columns.reverse(),
    (value: typeof request) => { value.parameters.warehouse.output_columns[1]!.label = "SKU" },
    (value: typeof request) => { value.parameters.warehouse.fields[0]!.field = "Supplier>SKU" },
    (value: typeof request) => { value.read.ports = [1] },
  ]) {
    const changed = structuredClone(request)
    mutate(changed)
    await Bun.write(requestPath, JSON.stringify(changed))
    expect((await validateNodeAttempt(task, dir)).failures).not.toEqual([])
  }
  await Bun.write(requestPath, JSON.stringify(request))
  for (const wrong of [oracle.replace("0003", "3"), oracle.replace("3,0012", "2,0012")]) {
    await Bun.write(csv, wrong)
    expect((await validateNodeAttempt(task, dir)).failures).not.toEqual([])
  }
}))

test.each([
  "valid", "missing request", "missing CSV", "symlink", "hardlink", "directory", "wrong CSV",
])("Warehouse runner validates workspace outputs (%s)", async variant => {
  const root = await mkdtemp(path.join(tmpdir(), "warehouse-runner-"))
  try {
    const [task] = await loadTasks(tasksDir, [warehouse])
    const config = { ...loadConfig(["--dry-run", "--skip-judge"], {
      EVAL_CLI_MODE: "fake", EVAL_WORKSPACE_ROOT: path.join(root, "workspace"), EVAL_PROFILE_DIR: path.join(root, "profile"),
    }), dryRun: false }
    await mkdir(config.profileDir, { mode: 0o700 })
    const script = path.join(root, "fixtures/fake-cli.ts")
    const request = JSON.stringify(await warehouseRequest(task!.dir))
    const resultName = warehouse + ".result.csv"
    const oracle = await Bun.file(path.join(task!.dir, "oracle.csv")).text()
    await Bun.write(path.join(root, "outside.json"), request)
    await Bun.write(script, `
      import path from "node:path"
      import { link, mkdir, symlink } from "node:fs/promises"
      if (Bun.argv[2] === "run") {
        const workdir = Bun.argv[Bun.argv.indexOf("--dir") + 1]
        const requestPath = path.join(workdir, "warehouse-request.json")
        const variant = ${JSON.stringify(variant)}
        if (variant === "symlink") await symlink(${JSON.stringify(path.join(root, "outside.json"))}, requestPath)
        else if (variant === "hardlink") await link(${JSON.stringify(path.join(root, "outside.json"))}, requestPath)
        else if (variant === "directory") await mkdir(requestPath)
        else if (variant !== "missing request") await Bun.write(requestPath, ${JSON.stringify(request)})
        if (variant !== "missing CSV") {
          await Bun.write(path.join(workdir, ${JSON.stringify(resultName)}),
            ${JSON.stringify(variant === "wrong CSV" ? "incomplete" : oracle)})
        }
      }
      await import(${JSON.stringify(path.join(evalsRoot, "fixtures/fake-cli.ts"))})
    `)
    const command = { ...agentCommand(config), cmd: [process.execPath, script] }
    const runDir = path.join(root, "results")
    const outDir = path.join(runDir, warehouse, "1")
    const { result } = await runAttempt({
      config, command, source: { kind: "dir", dir: path.join(root, "absent-studio-storage") },
      task: task!, attempt: 1, runId: "offline", runDir,
      signal: new AbortController().signal, profileRecovered: false, skipJudge: true,
    })
    const collected = variant === "valid" || variant === "wrong CSV"
    expect(result).toMatchObject({ status: collected ? "completed" : "no_artifact",
      package_path: null, cleanup_error: null, harness_error: null })
    expect(await Bun.file(path.join(outDir, "prompt.txt")).text()).toBe(task!.prompt)
    expect(await Bun.file(path.join(outDir, "artifact/results", resultName)).exists()).toBe(collected)
    expect(await Bun.file(path.join(outDir, "artifact/results/warehouse-request.json")).exists()).toBe(collected)
    expect(await afterAttempt(config, command, result, outDir)).toEqual({ recovered: false })
    await Bun.write(path.join(outDir, "result.json"), JSON.stringify(result))
    expect(await validateNodeAttempt(task!.dir, outDir)).toEqual({ errors: [],
      failures: variant === "valid" ? [] : variant === "wrong CSV" ? ["Warehouse: result bytes differ from oracle.csv"] : ["no_artifact"] })
  } finally { await rm(root, { recursive: true, force: true }) }
})

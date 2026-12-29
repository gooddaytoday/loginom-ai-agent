import path from "node:path"
import { readNodeXml, type NodeXml } from "./node-xml"
import { after, operationReceipts, readNodeEvents, type NodeCall } from "./node-events"
import { genericNodeCases, type GenericNodeCase } from "./node-cases"
import { checkOracle, compareCsv } from "./oracle"

export const genericNodeCaseIds: readonly string[] = Object.keys(genericNodeCases)
export const genericNodeChecks = ["graph", "result"]

type Acceptance = {
  required_type_fragments: string[]
  linked_nodes: boolean
  path: { from: string; to: string }
  inputs?: { type_fragment: string; suffixes: string[] }
}

async function loadAcceptance(taskDir: string): Promise<Acceptance> {
  const acceptance = await Bun.file(path.join(taskDir, "acceptance.json")).json() as Acceptance
  const types = acceptance?.required_type_fragments
  const route = acceptance?.path
  const inputs = acceptance?.inputs
  if (!Array.isArray(types) || types.length < 3 || new Set(types).size !== types.length ||
    types.some(type => typeof type !== "string" || !type.trim()) ||
    typeof acceptance.linked_nodes !== "boolean" || !route || route.from === route.to ||
    !types.includes(route.from) || !types.includes(route.to) ||
    (inputs !== undefined && (!inputs || inputs.type_fragment !== route.from ||
      !Array.isArray(inputs.suffixes) || !inputs.suffixes.length || new Set(inputs.suffixes).size !== inputs.suffixes.length ||
      inputs.suffixes.some(suffix => typeof suffix !== "string" || !suffix.trim()))) ||
    Object.keys(acceptance).some(key => !["required_type_fragments", "linked_nodes", "path", "inputs"].includes(key))) {
    throw Error("invalid acceptance.json")
  }
  return acceptance
}

function reachable(starts: string[], edges: Map<string, string[]>, excluded?: string) {
  const pending = [...starts]
  const seen = new Set<string>()
  while (pending.length) {
    const current = pending.pop()!
    if (current === excluded || seen.has(current)) continue
    seen.add(current)
    pending.push(...(edges.get(current) ?? []))
  }
  return seen
}

function portKind(name: string | undefined) {
  if (name === "Variables") return "variables"
  if (name && /DataSource|DataSet/i.test(name)) return "data"
  return undefined
}

export async function validateGenericNodeArtifacts(taskDir: string, attemptDir: string, id: string, sessionId: string) {
  const contract = Object.hasOwn(genericNodeCases, id) ? genericNodeCases[id] : undefined
  if (!contract) return { errors: [`unsupported node case: ${id}`], failures: [] }
  const acceptance = await loadAcceptance(taskDir)
  const lgd = contract.mode === "native"
  const helperType = contract.variant === "diff" ? "TBGCalcData"
    : lgd || contract.variant === "composite" ? "TBGSortingEngine" : undefined
  const sourceType = lgd ? contract.engine : "TBGImportTextFile"
  const expectedTypes = [sourceType, ...(lgd ? [] : [contract.engine]), ...(helperType ? [helperType] : []), "TBGExportTextFile"]
  if (!acceptance.required_type_fragments.includes(contract.engine) ||
    JSON.stringify(acceptance.inputs?.suffixes ?? []) !== JSON.stringify(Object.keys(contract.imports)) ||
    contract.strictTable && (!acceptance.linked_nodes || acceptance.path.from !== sourceType ||
      acceptance.path.to !== "TBGExportTextFile" || acceptance.required_type_fragments.length !== expectedTypes.length ||
      !expectedTypes.every(type => acceptance.required_type_fragments.includes(type))) ||
    contract.variant && (!acceptance.linked_nodes || acceptance.path.from !== "TBGImportTextFile" ||
      acceptance.path.to !== "TBGExportTextFile" ||
      contract.variant === "diff" && !acceptance.required_type_fragments.includes("TBGCalcData")))
    throw Error("acceptance.json differs from native case")
  const artifactDir = path.join(attemptDir, "artifact")
  const failures: string[] = []
  if (!(await Bun.file(path.join(artifactDir, "package.lgp")).exists())) return { errors: [], failures: ["missing artifact/package.lgp"] }
  const xml = await readNodeXml(artifactDir)
  if ("invalid" in xml) return { errors: [], failures: [`package: ${xml.invalid}`] }

  const key = (scope: string, id: string) => JSON.stringify([scope, id])
  const nodes = new Map(xml.nodes.map(node => [key(node.scope, node.id), node]))
  const matches = (type: string, fragment: string) => type === fragment || fragment === "TBGColUnionData" && type === "TBGColUnionDataEngine"
  const ofType = (fragment: string) => [...nodes].filter(([, node]) => matches(node.type, fragment)).map(([id]) => id)
  const { from, to } = acceptance.path
  const starts = ofType(from), ends = ofType(to)
  const resultNode = nodes.get(ends[0] ?? "")
  if (starts.length !== (acceptance.inputs?.suffixes.length ?? 1) || ends.length !== 1)
    failures.push("graph: unexpected source or export count")
  for (const fragment of acceptance.required_type_fragments)
    if (!ofType(fragment).length) failures.push(`graph: missing native type ${fragment}`)
  for (const node of nodes.values())
    if (node.type !== "TBGSortingEngine" && !acceptance.required_type_fragments.some(fragment => matches(node.type, fragment)))
      failures.push(`graph: unsupported node ${node.type} (manual result tables are forbidden)`)

  const outgoing = new Map<string, string[]>(), incoming = new Map<string, string[]>()
  const targetPorts = new Set<string>()
  for (const link of xml.links) {
    const source = key(link.scope, link.source.NodeGuid!), target = key(link.scope, link.target.NodeGuid!)
    const output = portKind(nodes.get(source)?.outputs[link.source.PortGuid!])
    const input = portKind(nodes.get(target)?.inputs[link.target.PortGuid!])
    const port = key(target, link.target.PortGuid!)
    if (!output || input !== output || source === target || targetPorts.has(port)) {
      failures.push("graph: invalid or competing port link")
      continue
    }
    targetPorts.add(port)
    outgoing.set(source, [...(outgoing.get(source) ?? []), target])
    incoming.set(target, [...(incoming.get(target) ?? []), source])
  }
  const fromSource = reachable(starts, outgoing), toExport = reachable(ends, incoming)
  if (starts.some(id => !toExport.has(id)) || ends.some(id => !fromSource.has(id)))
    failures.push(`graph: missing path from ${from} to ${to}`)
  if (acceptance.linked_nodes && [...nodes.keys()].some(id => !fromSource.has(id) || !toExport.has(id)))
    failures.push("graph: node lies outside the source-to-export path")
  for (const fragment of acceptance.required_type_fragments.filter(type => type !== from && type !== to)) {
    const [node, ...duplicates] = ofType(fragment)
    if (node === undefined || duplicates.length || !fromSource.has(node) || !toExport.has(node) ||
      ends.some(id => reachable(starts, outgoing, node).has(id)))
      failures.push(`graph: source-to-export paths must use one native ${fragment}`)
  }

  const target = nodes.get(ofType(contract.engine)[0] ?? "")
  const helpers = helperType ? ofType(helperType) : []
  const helper = nodes.get(helpers[0] ?? "")
  const variables: Field[] | undefined = contract.mode === "columns"
    ? await Bun.file(path.join(taskDir, "data/variables.json")).json() : undefined
  const fields = variables ?? Object.entries(contract.output!).map(([name, type]) => ({
    name, type, label: lgd ? name : contract.variant === "composite" && name === "RefName" ? "LookupName" : undefined,
  }))
  const targetFields = contract.variant === "diff" ? fields.slice(0, -1) : fields
  const ordered = !!variables || !!contract.variant || !!contract.strictTable
  const sources = starts.map(key => nodes.get(key)!)
  const ports = dataPorts(target?.inputs)
  for (const [index, suffix] of (acceptance.inputs?.suffixes ?? []).entries()) {
    const types = Object.entries(contract.imports[suffix]!)
    const readers = sources.filter(node => inputFileMatches(node.engine.FileName, suffix))
    const reader = readers[0]
    if (readers.length !== 1 || !reader) {
      failures.push(`inputs: expected one reader for ${suffix}`)
      continue
    }
    if (lgd) {
      const file = Bun.file(path.join(taskDir, "inputs", suffix))
      if (!await file.exists() || new Bun.CryptoHasher("sha256").update(await file.bytes()).digest("hex") !== lgdSha256)
        failures.push("inputs: LGD fixture digest differs")
      continue
    }
    if (!csvSettings(reader) || reader.columns.length !== types.length ||
      (contract.mode === "left" || contract.variant || contract.strictTable) && (reader.engine.ValueNull ?? "?") !== "?" ||
      types.some(([name, type]) => !reader.columns.some(c => c.Name === name && c.DataType === xmlTypes[type] && c.UsageType === "utActive")))
      failures.push(`engine: CSV settings or input types differ for ${suffix}`)
    if ((sources.length > 1 || contract.variant || contract.strictTable) &&
      !xml.links.some(link => link.scope === target?.scope && link.source.NodeGuid === reader.id &&
        link.target.NodeGuid === target?.id && link.target.PortGuid === ports[index] &&
        (!contract.strictTable || link.source.PortGuid === dataPorts(reader.outputs)[0])))
      failures.push(`graph: wrong input for ${suffix}`)
  }
  const chain = [target, ...(helperType ? [helper] : []), resultNode]
  const outputPorts = chain.slice(0, -1).map((current, i) => xml.links.find(link => current &&
    link.scope === current.scope && link.source.NodeGuid === current.id && link.target.NodeGuid === chain[i + 1]?.id)?.source.PortGuid)
  const chainSize = (lgd ? 0 : starts.length) + chain.length
  if ((contract.variant || contract.strictTable) && (nodes.size !== chainSize || helperType && helpers.length !== 1 ||
    xml.links.length !== chainSize - 1 || outputPorts.some((port, i) => !port ||
      contract.strictTable && port !== dataPorts(chain[i]?.outputs)[0]))) {
    failures.push("graph: unexpected native source-to-export chain")
  }
  if (!target || !engineSettings(contract, target.engine) ||
    !savedSchema(target, targetFields, ordered && contract.variant !== "diff", !!variables))
    failures.push("engine: native settings or output fields differ")
  if (helper && contract.variant === "diff" && (!savedSchema(helper, fields, true) ||
    !await engineXPath(artifactDir, helper, "Expressions/Item", "@Name='Diff' and @DataType='dtInteger' and translate(@Expression, ' ', '')='Value-Value_H_1'"))) {
    failures.push("engine: native Diff expression or output fields differ")
  }
  if (helper && contract.variant === "composite" &&
    !await engineXPath(artifactDir, helper, "SortingColumns/Item", "@Name='RowID' and (not(@SortDirection) or @SortDirection='sdAsc')"))
    failures.push("engine: ascending RowID sort required")
  if (helper && lgd && (!savedSchema(helper, fields, true) ||
    !await engineXPath(artifactDir, helper, "SortingColumns/Item", "@Name='Id' and @SortDirection='sdDesc'")))
    failures.push("engine: descending Id sort required")
  if (!resultNode || !csvSettings(resultNode) || resultNode.engine.CaptionType !== "ctUseColumnNames" || (resultNode.engine.ValueNull ?? "?") !== "?")
    failures.push("engine: native CSV export settings differ")
  if (variables && sources[0] && !await calculatorSchema(artifactDir, sources[0], variables))
    failures.push("engine: variable definitions differ")

  if (target) {
    const raw = Bun.file(path.join(attemptDir, "events.jsonl"))
    if (!await raw.exists()) failures.push("events: missing events.jsonl")
    else {
      const readProof = executionProof(await raw.text(), sessionId, lgd)
      const oracle = await Bun.file(path.join(taskDir, "oracle.csv")).text()
      const targetOracle = lgd ? "source-oracle.csv" : contract.variant === "diff" ? "window-oracle.csv" : undefined
      const primary = { fields: targetFields, oracle: targetOracle ? await Bun.file(path.join(taskDir, targetOracle)).text() : oracle,
        guid: contract.variant || contract.strictTable ? outputPorts[0] : undefined, realTolerances: contract.realTolerances }
      const secondary = await Promise.all((contract.sideOutputs ?? []).map(async (columns, index) => ({
        fields: Object.entries(columns).map(([name, type]) => ({ name, type })),
        oracle: await Bun.file(path.join(taskDir, `port-${index + 1}-oracle.csv`)).text(),
        guid: dataPorts(target.outputs)[index + 1],
      })))
      const proof = readProof(contract, target, [primary, ...secondary], sources[0])
      if (!proof) failures.push("events: matching native settings, completed execution and full typed read required")
      if (helper && contract.variant === "diff") {
        const calculator = { type: "transform.calculator", mode: "expression", variant: "diff" } as const
        const calc = readProof(calculator, helper, [{ fields, oracle, guid: outputPorts[1] }])
        if (!calc || !proof || !sameNode(calc.receipt.output.node, { ...proof.receipt.output.node, node_id: helper.id }) ||
          !after(calc.request, proof.receipt))
          failures.push("events: matching Diff expression, completed execution and full calculator read required")
      }
      if (helper && lgd) {
        const sorting = { type: "transform.sorting", mode: "keys", strictTable: true } as const
        const sorted = readProof(sorting, helper, [{ fields, oracle, guid: outputPorts[1] }])
        if (!sorted || !proof || !sameNode(sorted.receipt.output.node, { ...proof.receipt.output.node, node_id: helper.id }) ||
          !after(sorted.request, proof.reads[0]!.receipt))
          failures.push("events: full sorted read after the standalone LGD read required")
      }
    }
  }

  const csv = await checkOracle({ dir: taskDir, oracle: "oracle.csv", oracleTolerance: 0 }, artifactDir, csvContract(fields, ordered, contract.realTolerances))
  if (!csv.passed) failures.push(`result: ${csv.error}`)
  const filename = path.posix.basename(resultNode?.engine.FileName ?? "")
  if (!filename.endsWith(".result.csv") || !(await Bun.file(path.join(artifactDir, "results", filename)).exists()))
    failures.push("result: CSV does not match the native export destination")
  return { errors: [], failures }
}

type Field = { name: string; type: string; label?: string }
type TableRead = { fields: Field[]; oracle: string; guid?: string; realTolerances?: Record<string, number> }

function csvContract(fields: Field[], ordered: boolean, realTolerances?: Record<string, number>) {
  return { columns: Object.fromEntries(fields.map(({ name, type }) => [name, type])), ordered, realTolerances }
}

function sameList(actual: unknown, expected: unknown[]) {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((value, i) => value === expected[i])
}

function dataPorts(ports: NodeXml["outputs"] = {}) {
  return Object.keys(ports).filter(port => portKind(ports[port]) === "data")
}

function inputFileMatches(filename: string | undefined, suffix: string) {
  const base = path.posix.basename(filename ?? "")
  return base === suffix || base.endsWith(`-${suffix}`)
}
type Evidence = NodeCall["output"]
const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", boolean: "dtBoolean", datetime: "dtDateTime", string: "dtString" }
const tools = new Set(["loginom_dock_node_apply", "loginom_dock_node_wait", "loginom_dock_node_resume",
  "loginom_dock_node_status", "loginom_dock_node_read"])
const deliveryTool = "loginom_dock_artifact_deliver"
const deliveryTools = new Set([deliveryTool, "loginom_dock_artifact_delivery_resume", "loginom_dock_artifact_delivery_status"])
const lgdSha256 = "f748f8652775e1173a34c91fe83c5ffe2d51f3b4985e2d612dbab5d086d18725"

function csvSettings(node: NodeXml) {
  return node.engine.CodePage === "65001" && node.engine.DelimiterChar === "," && (node.engine.DecimalSeparator ?? ".") === "."
}

// shortcut: the serialized enums are provisional until the first live references. Also require the observed Dock settings.
function engineSettings(contract: GenericNodeCase, engine: NodeXml["engine"]) {
  if (contract.variant === "named")
    return (engine.TailsAlignType ?? "tatMax") === "tatMax" && !["rptRepeat", "rptLast"].includes(engine.RowsPaddingType ?? "")
  if (contract.variant === "diff")
    return !["irpLeave", "irpDeleteAll"].includes(engine.IncompleteRecordsProcessing ?? "")
  if (contract.variant === "composite" && engine.DisplayNamePrefix !== "Lookup") return false
  switch (contract.mode) {
    case "lag": return engine.IncompleteRecordsProcessing === "irpDeleteAll"
    case "positional": return engine.TailsAlignType === "tatMax" && engine.RowsPaddingType === "rptRepeat"
    case "left": return engine.UsePrefixes === "true" && engine.NamePrefix === "Ref"
    case "columns": return engine.ResultTableKind === "vdtrColumns"
    case "shares": return true // Rounding and balancing are checked in the observed readback.
    case "pearson": return engine.CorrTypes === "caPirson"
    case "native":
    case "internal":
    case "edit": return true // Checked against the observed native settings below.
  }
}

async function engineXPath(artifactDir: string, node: NodeXml, child: string, predicate: string) {
  const [unit, index] = node.scope.split(":")
  const items = `(//WorkFlow)[${Number(index) + 1}]/Nodes/Item/Component/Engine[@*[local-name()='type']='${node.type}']/${child}`
  const xpath = `count(${items})=1 and boolean(${items}[${predicate}])`
  const result = await Bun.$`xmllint --nonet --xpath ${xpath} ${path.join(artifactDir, "unpacked", unit!)}`.quiet().nothrow()
  return result.exitCode === 0 && result.text().trim() === "true"
}

function savedSchema(target: NodeXml, fields: Field[], ordered: boolean, identityMapping = false) {
  const columns = target.output_columns ?? []
  return columns.length === fields.length && fields.every((field, i) => {
    const column = ordered ? columns[i] : columns.find(c => c.Name === field.name)
    return column?.Name === field.name && column.DataType === xmlTypes[field.type] &&
      (field.label === undefined || ("DisplayName" in column ? column.DisplayName : column.Name) === field.label) &&
      (!identityMapping || (column.source ?? field.name) === field.name)
  })
}

// The shared inspector verifies the unpacked bytes, but does not expose calculator expressions.
async function calculatorSchema(artifactDir: string, source: NodeXml, variables: Field[]) {
  const [unit, index] = source.scope.split(":")
  const items = `(//WorkFlow)[${Number(index) + 1}]/Nodes/Item/Component/Engine[@*[local-name()='type']='TBGCalcVariables']/Expressions/Item`
  const checks = variables.map((v, i) =>
    `${items}[${i + 1}][@Name='${v.name}' and @DataType='${xmlTypes[v.type]}' and @DisplayName='${v.label}' and normalize-space(@Expression)]`)
  const xpath = [`count(${items})=${variables.length}`, ...checks].join(" and ")
  const result = await Bun.$`xmllint --nonet --xpath ${xpath} ${path.join(artifactDir, "unpacked", unit!)}`.quiet().nothrow()
  return result.exitCode === 0 && result.text().trim() === "true"
}

function sameNode(node: Evidence, ref: Evidence | undefined) {
  return ["node_id", "document_id", "workflow_id"].every(key => typeof node[key] === "string" && node[key].trim() && node[key] === ref?.[key])
}

type NativeOperation = Pick<GenericNodeCase, "type" | "variant" | "strictTable"> & { mode: GenericNodeCase["mode"] | "expression" | "keys" }

function nativeSettings(contract: NativeOperation, rb: Evidence, target: NodeXml, execution: string, source?: NodeXml) {
  if (rb.scope !== "observed_before_verified_finish" || rb.values_are !== "observed_ui_values" ||
    contract.mode !== "native" && rb.mode !== contract.mode ||
    !contract.strictTable && contract.mode !== "lag" && rb.output_mapping?.port !== 0) return false
  switch (contract.mode) {
    case "native":
      return rb.kind === "lgd_import" && rb.source?.checksum === true && rb.source.compression === "LZ4" &&
        rb.source.written_checksum === "Сжатых данных" && rb.source.connection === "Локальное" &&
        !rb.source.source_variable && rb.source.source_path === target.engine.FileName && rb.output_mapping?.port === 0
    case "keys":
      return rb.kind === "sorting" && rb.output_mapping?.port === 0 && rb.keys?.length === 1 &&
        rb.keys[0].name === "Id" && rb.keys[0].direction === "DESC"
    case "internal":
      return rb.kind === "binning" && rb.field === "X" && rb.type === "real" && rb.method === "count" &&
        rb.size === 2 && sameList(rb.limits, [0, 20]) && rb.rounding === false && rb.open_ends === false &&
        rb.state === "materialized" && twoIntervals(rb.intervals) && rb.training?.model?.state === "materialized" &&
        twoIntervals(rb.training.model.intervals) && trainedOnInput(rb, execution, source)
    case "edit": {
      const field = rb.fields?.[0]
      return rb.kind === "elim_outlier" && rb.ordered === false && rb.fields?.length === 1 &&
        field?.name === "X" && field.method === "sd" && field.outlier_factor === 1 && field.extreme_factor === 2 &&
        field.outlier_policy === "mean" && field.extreme_policy === "mean" &&
        rb.training_basis === "current_input" && trainedOnInput(rb, execution, source)
    }
    case "pearson":
      return rb.kind === "corr_analysis" && sameList(rb.coefficients, ["pearson"]) &&
        sameList(rb.first_set, ["X", "Y"]) && sameList(rb.second_set, ["Z", "W"])
    case "lag": {
      const diff = contract.variant === "diff"
      const windows = diff ? [["RowID", 0, 0], ["Value", 1, 0]] : [["Month", 0, 0], ["Sales", 3, 1], ["Price", 1, 0]]
      return rb.kind === "sliding_window" && rb.incomplete_records === (diff ? "drop_added" : "drop_all_incomplete") &&
        rb.output_port === 0 && rb.windows?.length === windows.length && windows.every(([name, history, horizon]) =>
          rb.windows.some((w: Evidence) => w.field === name && w.history === history && w.horizon === horizon))
    }
    case "positional":
      return rb.kind === "col_union" && rb.settings?.row_count === "maximum" &&
        rb.settings.padding === (contract.variant === "named" ? "null" : "repeat")
    case "left": {
      const table = rb.tables?.[0]
      const composite = contract.variant === "composite"
      const keys = composite ? ["Code", "Zone"] : ["Key"]
      return rb.kind === "enrich" && rb.prefixes?.enabled === true && rb.prefixes.name === "Ref" &&
        (!composite || rb.prefixes.label === "Lookup") && rb.tables?.length === 1 && table.port === 1 &&
        table.keys?.length === keys.length && keys.every(name => table.keys.some((key: Evidence) => key.main === name && key.lookup === name))
    }
    case "shares": {
      const settings = rb.ungroup
      return rb.kind === "ungroup" && settings?.rounding?.format === "none" && settings.balance === "none" &&
        settings.value_field === "Total" && settings.item_field === "Item" && settings.share_field === "Share" &&
        settings.keys?.length === 1 && settings.keys[0].total === "Group" && settings.keys[0].support === "Group"
    }
    case "expression": {
      const expression = rb.expressions?.[0]
      return rb.kind === "calculator" && rb.expressions?.length === 1 && expression.name === "Diff" && expression.type === "integer" &&
        expression.replace === false && expression.intermediate === false && expression.formula?.replace(/\s/g, "") === "Value-Value_H_1"
    }
    case "columns":
      return rb.kind === "variables_to_table" && rb.variable_input?.kind === "variables" &&
        rb.variable_input.input === 0 && rb.variable_input.output === 0 && source?.type === "TBGCalcVariables" &&
        source.outputs[rb.variable_input.source_port_guid] === "Variables" && target.inputs[rb.variable_input.target_port_guid] === "Variables" &&
        sameNode({ ...rb.node, node_id: source.id }, rb.variable_input.source)
  }
}

function twoIntervals(intervals: Evidence[] | undefined) {
  return Array.isArray(intervals) && intervals.length === 2 && intervals.every((bin, i) =>
    bin.number === i && bin.lower === i * 10 && bin.upper === (i + 1) * 10 &&
    bin.label === (i === 0 ? "[0..10]" : "(10..20]") && bin.lower_included === (i === 0) && bin.upper_included === true)
}

function trainedOnInput(rb: Evidence, execution: string, source?: NodeXml) {
  const training = rb.training, input = training?.source?.[0]
  return !!source && training?.status === "trained" && typeof training.execution_id === "string" &&
    !!training.execution_id.trim() && training.execution_id !== execution && sameNode(rb.node, training.node) &&
    training.source?.length === 1 && input?.input === 0 && input.output === 0 &&
    sameNode({ ...rb.node, node_id: source.id }, input.node)
}

type Receipts = ReturnType<typeof operationReceipts>["receipts"]

function verifiedLgdDelivery(deliveries: Receipts, request: NodeCall, destination: string) {
  const input = request.input.parameters?.source
  const transfer = deliveries.findLast(({ receipt }) =>
    after(request, receipt) && (receipt.output.outcome ?? receipt.output.output)?.destination === destination)
  if (!transfer || input?.kind !== "verified_delivery" || typeof input.upload_operation_id !== "string" ||
    !input.upload_operation_id || !input.artifact_id) return false
  const output = transfer.receipt.output.outcome ?? transfer.receipt.output.output
  return transfer.request.input.operation_id === transfer.receipt.input.operation_id &&
    (transfer.request === transfer.receipt || after(transfer.receipt, transfer.request)) &&
    transfer.request.input.artifact_id === input.artifact_id && output.upload_operation_id === input.upload_operation_id &&
    output.cleanup_complete === true && output.upload_completion_verified === true && output.bytes === 334 && output.sha256 === lgdSha256
}

function executionProof(raw: string, sessionId: string, lgd: boolean) {
  let bound: Receipts
  let deliveries: Receipts = []
  try {
    const events = readNodeEvents(raw, { sessionId, tools: lgd ? new Set([...tools, ...deliveryTools]) : tools })
    const { receipts, failures } = operationReceipts({ ...events, calls: events.calls.filter(call => tools.has(call.tool)) })
    if (failures.length) return () => undefined
    bound = receipts.filter(({ request, receipt }) => request.input.operation_id?.trim() &&
      request.input.operation_id === receipt.input.operation_id && (request === receipt || after(receipt, request)))
    if (lgd) {
      const delivery = operationReceipts({ ...events, calls: events.calls.filter(call => deliveryTools.has(call.tool)) },
        call => call.tool === deliveryTool, call => (call.output.outcome ?? call.output.output)?.status === "SUCCEEDED")
      if (delivery.failures.length) return () => undefined
      deliveries = delivery.receipts
    }
  } catch {
    return () => undefined
  }
  return (contract: NativeOperation, target: NodeXml, tables: TableRead[], source?: NodeXml) => {
    try {
      const applied = bound.findLast(({ request, receipt }) => request.tool.endsWith("node_apply") &&
        receipt.output.node?.node_id === target.id && receipt.output.configuration?.status === "applied")
      if (!applied) return
      const request = applied.request.input, result = applied.receipt.output, node = result.node, rb = result.configuration.readback
      const execution = result.execution?.execution_id
      if (request.target?.type !== contract.type || request.mode !== contract.mode || request.finish !== "execute" ||
        request.document_id !== node.document_id || request.workflow_ref?.workflow_id !== node.workflow_id ||
        !(request.target.kind === "new" || request.target.kind === "existing" && sameNode(node, request.target.ref)) ||
        !sameNode(node, rb?.node) || result.execution?.status !== "completed" || !execution?.trim() ||
        !nativeSettings(contract, rb, target, execution, source)) return
      if (contract.mode === "native" && !verifiedLgdDelivery(deliveries, applied.request, rb.source.source_path)) return
      const reads = tables.map((table, index) => bound.find(pair => {
        const read = pair.request.input, r = pair.receipt.output
        if (pair !== applied && !(pair.request.tool.endsWith("node_read") && read.source_operation_id === request.operation_id &&
          after(pair.request, applied.receipt) && sameNode(node, r.node) && r.execution?.status === "completed" &&
          (r.execution.execution_id === execution || !contract.strictTable && read.execution === "execute"))) return false
        if (contract.strictTable && !(read.read?.ports ?? [0]).includes(index)) return false
        return completeTable(r, rb, target, contract, table, index)
      }))
      if (reads.every(read => read !== undefined)) return { ...applied, reads }
    } catch {
      // Malformed tool evidence cannot establish a completed run.
      return
    }
  }
}

function completeTable(result: Evidence, rb: Evidence, target: NodeXml, contract: NativeOperation, table: TableRead, index: number) {
  const { mode, variant, strictTable } = contract
  const { fields, oracle, guid, realTolerances } = table
  const ordered = !!strictTable || mode === "columns" || !!variant && mode !== "lag"
  const execution = result.execution.execution_id, output = result.output
  if (!execution?.trim() || output?.status !== "complete" || output.execution_id !== execution || !Array.isArray(output.ports) ||
    !strictTable && output.ports.length !== 1) return false
  const ports: Evidence[] = output.ports
  const port = ports.find(p => p.port === index)
  if (!port || ports.filter(p => p.port === index).length !== 1 || port.fresh !== true || port.execution_id !== execution ||
    portKind(target.outputs[port.port_guid]) !== "data" || (guid !== undefined && port.port_guid !== guid) || (strictTable && guid === undefined) ||
    port.precision?.numbers_verified !== true || port.precision.limitations?.length || port.sample_complete !== true || !Array.isArray(port.sample) ||
    port.sample.length !== port.row_count || port.sample_rows !== port.row_count) return false
  const mapping = mode === "lag" ? rb.fields : mode === "internal" || mode === "edit"
    ? rb.output_mappings?.find((p: Evidence) => p.port === index)?.fields : rb.output_mapping?.fields
  const schema: (Field & { index: number })[] = port.schema
  if (!Array.isArray(schema) || mode !== "pearson" && (!Array.isArray(mapping) || mapping.length !== fields.length) || schema.length !== fields.length ||
    (index === 0 && !savedSchema(target, schema, ordered, mode === "columns")) || new Set(schema.map(c => c.name)).size !== fields.length || schema.some((c, i) => {
      const expected = ordered ? fields[i] : fields.find(field => field.name === c.name)
      if (!expected || c.index !== i || c.name !== expected.name || c.type !== expected.type || typeof c.label !== "string" ||
        expected.label !== undefined && c.label !== expected.label) return true
      if (mode === "pearson") return false
      const mapped = mapping[i]
      return mapped.name !== c.name || mapped.type !== c.type || mapped.label !== c.label ||
        (strictTable ? mapped.excluded === true || mapped.source_name !== c.name : mapped.excluded !== false) ||
        mode === "native" && mapped.data_kind !== (c.type === "real" ? "Непрерывный" : "Дискретный") ||
        mode === "lag" && !windowOrigin(mapped, variant === "diff") ||
        (mode === "columns" || mode === "expression" || variant === "composite" || variant === "null-shares") && mapped.source_name !== c.name
    })) return false
  if (variant === "named") {
    const codes = mapping.filter((field: Evidence) => ["MainCode", "AttachedCode"].includes(field.name))
    if (codes.length !== 2 || new Set(codes.map((field: Evidence) => field.source_name)).size !== 2 ||
      codes.some((field: Evidence) => !["Code", "Code_1"].includes(field.source_name)) ||
      mapping.some((field: Evidence) => !codes.includes(field) && field.source_name !== field.name)) return false
  }
  const rows: string[][] = port.sample.map((row: Evidence[]) => {
    if (!Array.isArray(row) || row.length !== fields.length) throw Error("incomplete row")
    return row.map((cell, i) => {
      if (cell.type !== schema[i]!.type) throw Error("cell type")
      if (cell.is_null === true && cell.value === null) return "?"
      const value = cell.value
      if (cell.is_null !== false || value == null || value === "?") throw Error("invalid cell")
      if (cell.type === "boolean" && typeof value === "boolean") return value ? "True" : "False"
      if (cell.type === "integer" && (Number.isSafeInteger(value) || typeof value === "string" && /^-?\d+$/.test(value))) return String(value)
      if (cell.type === "real" && Number.isFinite(value)) return String(value)
      if (cell.type === "datetime" && typeof value === "string" && strictTable)
        return value.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.000)?$/, "$1 $2")
      if (["string", "datetime"].includes(cell.type) && typeof value === "string") return value
      throw Error("invalid typed value")
    })
  })
  // Enrich is read upstream of the export sort.
  const names = schema.map(c => c.name)
  if (variant === "composite") {
    const key = names.indexOf("RowID")
    rows.sort((a, b) => {
      const left = BigInt(a[key]!), right = BigInt(b[key]!)
      return left < right ? -1 : left > right ? 1 : 0
    })
  } else if (mode === "left") {
    const key = names.indexOf("RowID"), ref = names.indexOf("RefName")
    rows.sort((a, b) => Number(a[key]) - Number(b[key]) || a[ref]!.localeCompare(b[ref]!))
  }
  const csv = [names, ...rows].map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(",")).join("\n")
  return compareCsv(oracle, csv, 0, csvContract(fields, ordered, realTolerances)).passed
}

function windowOrigin(field: Evidence, diff: boolean) {
  const offset = field.offset
  const suffix = offset === 0 ? "" : `_${offset < 0 ? "H" : "F"}_${Math.abs(offset)}`
  return Number.isInteger(offset) && (diff ? ["RowID", "Value"] : ["Month", "Sales", "Price"]).includes(field.source_field) &&
    field.name === field.source_field + suffix
}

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
  const helperType = contract.variant === "diff" ? "TBGCalcData" : contract.variant === "composite" ? "TBGSortingEngine" : undefined
  if (!acceptance.required_type_fragments.includes(contract.engine) ||
    JSON.stringify(acceptance.inputs?.suffixes ?? []) !== JSON.stringify(Object.keys(contract.imports)) ||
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
    name, type, label: contract.variant === "composite" && name === "RefName" ? "LookupName" : undefined,
  }))
  const targetFields = contract.variant === "diff" ? fields.slice(0, -1) : fields
  const ordered = !!variables || !!contract.variant
  const sources = starts.map(key => nodes.get(key)!)
  const ports = Object.keys(target?.inputs ?? {}).filter(port => portKind(target?.inputs[port]) === "data")
  for (const [index, suffix] of (acceptance.inputs?.suffixes ?? []).entries()) {
    const types = Object.entries(contract.imports[suffix]!)
    const readers = sources.filter(node => {
      const file = path.posix.basename(node.engine.FileName ?? "")
      return file === suffix || file.endsWith(`-${suffix}`)
    })
    const reader = readers[0]
    if (readers.length !== 1 || !reader) {
      failures.push(`inputs: expected one reader for ${suffix}`)
      continue
    }
    if (!csvSettings(reader) || reader.columns.length !== types.length ||
      (contract.mode === "left" || contract.variant) && (reader.engine.ValueNull ?? "?") !== "?" ||
      types.some(([name, type]) => !reader.columns.some(c => c.Name === name && c.DataType === xmlTypes[type] && c.UsageType === "utActive")))
      failures.push(`engine: CSV settings or input types differ for ${suffix}`)
    if ((sources.length > 1 || contract.variant) && !xml.links.some(link => link.scope === target?.scope && link.source.NodeGuid === reader.id &&
      link.target.NodeGuid === target?.id && link.target.PortGuid === ports[index]))
      failures.push(`graph: wrong input for ${suffix}`)
  }
  const chain = [target, ...(helperType ? [helper] : []), resultNode]
  const outputPorts = chain.slice(0, -1).map((current, i) => xml.links.find(link => current &&
    link.scope === current.scope && link.source.NodeGuid === current.id && link.target.NodeGuid === chain[i + 1]?.id)?.source.PortGuid)
  if (contract.variant && (nodes.size !== starts.length + chain.length || helperType && helpers.length !== 1 ||
    xml.links.length !== starts.length + chain.length - 1 || outputPorts.some(port => !port))) {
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
  if (!resultNode || !csvSettings(resultNode) || resultNode.engine.CaptionType !== "ctUseColumnNames" || (resultNode.engine.ValueNull ?? "?") !== "?")
    failures.push("engine: native CSV export settings differ")
  if (variables && sources[0] && !await calculatorSchema(artifactDir, sources[0], variables))
    failures.push("engine: variable definitions differ")

  if (target) {
    const raw = Bun.file(path.join(attemptDir, "events.jsonl"))
    if (!await raw.exists()) failures.push("events: missing events.jsonl")
    else {
      const readProof = executionProof(await raw.text(), sessionId)
      const oracle = await Bun.file(path.join(taskDir, "oracle.csv")).text()
      const targetOracle = contract.variant === "diff" ? await Bun.file(path.join(taskDir, "window-oracle.csv")).text() : oracle
      const proof = readProof(contract, target, targetFields, targetOracle, contract.variant ? outputPorts[0] : undefined, sources[0])
      if (!proof) failures.push("events: matching native settings, completed execution and full typed read required")
      if (helper && contract.variant === "diff") {
        const calculator = { type: "transform.calculator", mode: "expression", variant: "diff" } as const
        const calc = readProof(calculator, helper, fields, oracle, outputPorts[1])
        if (!calc || !proof || !sameNode(calc.receipt.output.node, { ...proof.receipt.output.node, node_id: helper.id }) ||
          !after(calc.request, proof.receipt))
          failures.push("events: matching Diff expression, completed execution and full calculator read required")
      }
    }
  }

  const csv = await checkOracle({ dir: taskDir, oracle: "oracle.csv", oracleTolerance: 0 }, artifactDir, csvContract(fields, ordered))
  if (!csv.passed) failures.push(`result: ${csv.error}`)
  const filename = path.posix.basename(resultNode?.engine.FileName ?? "")
  if (!filename.endsWith(".result.csv") || !(await Bun.file(path.join(artifactDir, "results", filename)).exists()))
    failures.push("result: CSV does not match the native export destination")
  return { errors: [], failures }
}

type Field = { name: string; type: string; label?: string }
function csvContract(fields: Field[], ordered: boolean) {
  return { columns: Object.fromEntries(fields.map(({ name, type }) => [name, type])), ordered }
}
type Evidence = NodeCall["output"]
const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", boolean: "dtBoolean", datetime: "dtDateTime", string: "dtString" }
const tools = new Set(["loginom_dock_node_apply", "loginom_dock_node_wait", "loginom_dock_node_resume",
  "loginom_dock_node_status", "loginom_dock_node_read"])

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

type NativeOperation = Pick<GenericNodeCase, "type" | "variant"> & { mode: GenericNodeCase["mode"] | "expression" }

function nativeSettings(contract: NativeOperation, rb: Evidence, target: NodeXml, source?: NodeXml) {
  if (rb.scope !== "observed_before_verified_finish" || rb.values_are !== "observed_ui_values" ||
    rb.mode !== contract.mode || contract.mode !== "lag" && rb.output_mapping?.port !== 0) return false
  switch (contract.mode) {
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

function executionProof(raw: string, sessionId: string) {
  let bound: ReturnType<typeof operationReceipts>["receipts"]
  try {
    const { receipts, failures } = operationReceipts(readNodeEvents(raw, { sessionId, tools }))
    if (failures.length) return () => undefined
    bound = receipts.filter(({ request, receipt }) => request.input.operation_id?.trim() &&
      request.input.operation_id === receipt.input.operation_id && (request === receipt || after(receipt, request)))
  } catch {
    return () => undefined
  }
  return (contract: NativeOperation, target: NodeXml, fields: Field[], oracle: string, portGuid?: string, source?: NodeXml) => {
    try {
      const applied = bound.findLast(({ request, receipt }) => request.tool.endsWith("node_apply") &&
        receipt.output.node?.node_id === target.id && receipt.output.configuration?.status === "applied")
      if (!applied) return
      const request = applied.request.input, result = applied.receipt.output, node = result.node, rb = result.configuration.readback
      if (request.target?.type !== contract.type || request.mode !== contract.mode || request.finish !== "execute" ||
        request.document_id !== node.document_id || request.workflow_ref?.workflow_id !== node.workflow_id ||
        !(request.target.kind === "new" || request.target.kind === "existing" && sameNode(node, request.target.ref)) ||
        !sameNode(node, rb?.node) || !nativeSettings(contract, rb, target, source) || result.execution?.status !== "completed" ||
        !result.execution.execution_id?.trim()) return
      const read = bound.some(pair => {
        const read = pair.request.input, r = pair.receipt.output
        if (pair !== applied && !(pair.request.tool.endsWith("node_read") && read.source_operation_id === request.operation_id &&
          after(pair.request, applied.receipt) && sameNode(node, r.node) && r.execution?.status === "completed" &&
          (read.execution === "execute" || r.execution.execution_id === result.execution.execution_id))) return false
        return completeTable(r, rb, target, contract, fields, oracle, portGuid)
      })
      if (read) return applied
    } catch {
      // Malformed tool evidence cannot establish a completed run.
      return
    }
  }
}

function completeTable(result: Evidence, rb: Evidence, target: NodeXml, contract: NativeOperation, fields: Field[], oracle: string, portGuid?: string) {
  const { mode, variant } = contract
  const ordered = mode === "columns" || !!variant && mode !== "lag"
  const execution = result.execution.execution_id, output = result.output, port = output?.ports?.[0]
  if (!execution?.trim() || output?.status !== "complete" || output.execution_id !== execution || output.ports?.length !== 1 ||
    port?.port !== 0 || port.fresh !== true || port.execution_id !== execution || portKind(target.outputs[port.port_guid]) !== "data" ||
    (portGuid !== undefined && port.port_guid !== portGuid) ||
    port.precision?.numbers_verified !== true || port.precision.limitations?.length || port.sample_complete !== true || !Array.isArray(port.sample) ||
    port.sample.length !== port.row_count || port.sample_rows !== port.row_count) return false
  const mapping = mode === "lag" ? rb.fields : rb.output_mapping?.fields
  const schema: (Field & { index: number })[] = port.schema
  if (!Array.isArray(schema) || !Array.isArray(mapping) || mapping.length !== fields.length || schema.length !== fields.length ||
    !savedSchema(target, schema, ordered, mode === "columns") || new Set(schema.map(c => c.name)).size !== fields.length || schema.some((c, i) => {
      const expected = ordered ? fields[i] : fields.find(field => field.name === c.name)
      const mapped = mapping[i]
      return c.index !== i || c.name !== expected?.name || c.type !== expected.type || typeof c.label !== "string" ||
        mapped.name !== c.name || mapped.type !== c.type || mapped.label !== c.label || mapped.excluded !== false ||
        expected.label !== undefined && c.label !== expected.label ||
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
  return compareCsv(oracle, csv, 0, csvContract(fields, ordered)).passed
}

function windowOrigin(field: Evidence, diff: boolean) {
  const offset = field.offset
  const suffix = offset === 0 ? "" : `_${offset < 0 ? "H" : "F"}_${Math.abs(offset)}`
  return Number.isInteger(offset) && (diff ? ["RowID", "Value"] : ["Month", "Sales", "Price"]).includes(field.source_field) &&
    field.name === field.source_field + suffix
}

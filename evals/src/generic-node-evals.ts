import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { matchNativeGraph, matchesInputFile, nativePort, readNodeXml, xsiType, type NodeXml, type PackageXml, type XmlSetting } from "./node-xml"
import { after, operationReceipts, readNodeEvents, type NodeCall } from "./node-events"
import { genericNodeCases, nativeNodeCases, warehouseNodeCase, type GenericNodeCase, type NativeNodeCase, type NodeStage } from "./node-cases"
import { checkOracle, compareCsv, parseCsv } from "./oracle"

export const genericNodeCaseIds: readonly string[] = [...Object.keys(genericNodeCases), ...Object.keys(nativeNodeCases), warehouseNodeCase]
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
  if (!Array.isArray(types) || types.length < 2 || new Set(types).size !== types.length ||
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

export async function validateGenericNodeArtifacts(taskDir: string, attemptDir: string, id: string, sessionId: string, packagePath?: string) {
  if (id === warehouseNodeCase) return validateWarehouseArtifact(taskDir, attemptDir)
  if (Object.hasOwn(nativeNodeCases, id))
    return validateNativeCase(taskDir, attemptDir, id, nativeNodeCases[id]!, sessionId, packagePath)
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
  const xml = await readNodeXml(artifactDir, true)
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
  const nativeInputs: { reader: NodeXml; suffix: string; bytes: Uint8Array }[] = []
  const inputsDir = path.join(taskDir, contract.variant || contract.strictTable ? "inputs" : "data")
  const ports = dataPorts(target?.inputs)
  for (const [index, suffix] of (acceptance.inputs?.suffixes ?? []).entries()) {
    const types = Object.entries(contract.imports[suffix]!)
    const readers = sources.filter(node => matchesInputFile(node.engine.FileName, suffix))
    const reader = readers[0]
    if (readers.length !== 1 || !reader) {
      failures.push(`inputs: expected one reader for ${suffix}`)
      continue
    }
    const file = Bun.file(path.join(inputsDir, suffix))
    if (await file.exists()) {
      const bytes = await file.bytes()
      nativeInputs.push({ reader, suffix, bytes })
      if (lgd && new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== lgdSha256)
        failures.push("inputs: LGD fixture digest differs")
    } else {
      failures.push(`inputs: missing fixture ${suffix}`)
    }
    if (lgd) continue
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
  const optionalSort = contract.variant === "composite"
  const chain = [target, ...(helperType && (!optionalSort || helper) ? [helper] : []), resultNode]
  const outputPorts = chain.slice(0, -1).map((current, i) => xml.links.find(link => current &&
    link.scope === current.scope && link.source.NodeGuid === current.id && link.target.NodeGuid === chain[i + 1]?.id)?.source.PortGuid)
  const chainSize = (lgd ? 0 : starts.length) + chain.length
  if ((contract.variant || contract.strictTable) && (nodes.size !== chainSize || helpers.length > 1 ||
    helperType && !optionalSort && !helper ||
    xml.links.length !== chainSize - 1 || outputPorts.some((port, i) => !port ||
      contract.strictTable && port !== dataPorts(chain[i]?.outputs)[0]))) {
    failures.push("graph: unexpected native source-to-export chain")
  }
  if (!target || !engineSettings(contract, target) ||
    !savedSchema(target, targetFields, ordered && contract.variant !== "diff", !!variables))
    failures.push("engine: native settings or output fields differ")
  if (helper && contract.variant === "diff" && (!savedSchema(helper, fields, true) ||
    !oneEngineItem(helper, "Expressions", item => item.Name === "Diff" && item.DataType === "dtInteger" &&
      item.Expression?.replaceAll(" ", "") === "Value-Value_H_1"))) {
    failures.push("engine: native Diff expression or output fields differ")
  }
  if (helper && contract.variant === "composite" &&
    !oneEngineItem(helper, "SortingColumns", item => item.Name === "RowID" && (item.SortDirection ?? "sdAsc") === "sdAsc"))
    failures.push("engine: ascending RowID sort required")
  if (helper && lgd && (!savedSchema(helper, fields, true) ||
    !oneEngineItem(helper, "SortingColumns", item => item.Name === "Id" && item.SortDirection === "sdDesc")))
    failures.push("engine: descending Id sort required")
  if (!resultNode || !csvSettings(resultNode) || resultNode.engine.CaptionType !== "ctUseColumnNames" || (resultNode.engine.ValueNull ?? "?") !== "?")
    failures.push("engine: native CSV export settings differ")
  if (variables && sources[0] && !calculatorSchema(sources[0], variables))
    failures.push("engine: variable definitions differ")

  const destination = resultNode?.engine.FileName
  const filename = path.posix.basename(destination ?? "")
  const resultFile = Bun.file(path.join(artifactDir, "results", filename))
  if (target) {
    const raw = Bun.file(path.join(attemptDir, "events.jsonl"))
    if (!await raw.exists()) failures.push("events: missing events.jsonl")
    else {
      const evidence = executionEvidence(await raw.text(), sessionId)
      const oracle = await Bun.file(path.join(taskDir, "oracle.csv")).text()
      const targetOracle = lgd ? "source-oracle.csv" : contract.variant === "diff" ? "window-oracle.csv" : undefined
      const primary = { fields: targetFields, oracle: targetOracle ? await Bun.file(path.join(taskDir, targetOracle)).text() : oracle,
        guid: contract.variant || contract.strictTable ? outputPorts[0] : undefined, realTolerances: contract.realTolerances }
      const secondary = await Promise.all((contract.sideOutputs ?? []).map(async (columns, index) => ({
        fields: Object.entries(columns).map(([name, type]) => ({ name, type })),
        oracle: await Bun.file(path.join(taskDir, `port-${index + 1}-oracle.csv`)).text(),
        guid: dataPorts(target.outputs)[index + 1],
      })))
      const proof = readProof(evidence, contract, target, [primary, ...secondary], sources[0])
      if (!proof) failures.push("events: matching native settings, completed execution and full typed read required")
      const targetExecution = appliedExecution(evidence?.nodes, target.id, contract.type)
      for (const { reader, suffix, bytes } of nativeInputs) {
        const imported = lgd ? targetExecution : appliedExecution(evidence?.nodes, reader.id, "imports.text")
        if (!targetExecution || !imported ||
          !verifiedInput(evidence?.deliveries ?? [], imported, reader.engine.FileName, bytes, lgd) ||
          !lgd && (!sameNode(imported.receipt.output.node, { ...targetExecution.receipt.output.node, node_id: reader.id }) ||
            !after(targetExecution.request, imported.receipt)))
          failures.push(`inputs: completed native import and verified delivery to the saved path required for ${suffix}`)
      }
      let exportAfter = proof?.reads[0]?.receipt
      if (helper && contract.variant === "diff") {
        const calculator = { type: "transform.calculator", mode: "expression", variant: "diff" } as const
        const calc = readProof(evidence, calculator, helper, [{ fields, oracle, guid: outputPorts[1] }])
        if (!calc || !proof || !sameNode(calc.receipt.output.node, { ...proof.receipt.output.node, node_id: helper.id }) ||
          !after(calc.request, proof.receipt))
          failures.push("events: matching Diff expression, completed execution and full calculator read required")
        exportAfter = calc?.reads[0]?.receipt
      }
      if (helper && lgd) {
        const sorting = { type: "transform.sorting", mode: "keys", strictTable: true } as const
        const sorted = readProof(evidence, sorting, helper, [{ fields, oracle, guid: outputPorts[1] }])
        if (!sorted || !proof || !sameNode(sorted.receipt.output.node, { ...proof.receipt.output.node, node_id: helper.id }) ||
          !after(sorted.request, proof.reads[0]!.receipt))
          failures.push("events: full sorted read after the standalone LGD read required")
        exportAfter = sorted?.reads[0]?.receipt
      }
      const [upstream] = incoming.get(ends[0] ?? "") ?? []
      const exporter = appliedExecution(evidence?.nodes, resultNode?.id, "exports.text")
      const exportSource = upstream && nodes.get(upstream)
      if (!exporter || !proof || !exportAfter || !exportSource || !destination || !remoteFile(destination) ||
        !remoteFile(packagePath) || path.posix.dirname(destination) !== path.posix.dirname(packagePath) ||
        !filename.endsWith(".result.csv") || !await resultFile.exists() ||
        !verifiedExport(exporter, exportAfter, proof.receipt.output.node, exportSource.id, destination, await resultFile.bytes()))
        failures.push("export: completed native export at the saved destination and matching fresh CSV bytes required")
    }
  }

  const csv = await checkOracle({ dir: taskDir, oracle: "oracle.csv", oracleTolerance: 0 }, artifactDir,
    { ...csvContract(fields, ordered, contract.realTolerances), delimiter: "," })
  if (!csv.passed) failures.push(`result: ${csv.error}`)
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

type Evidence = NodeCall["output"]
const xmlTypes: Record<string, string> = { integer: "dtInteger", real: "dtFloat", boolean: "dtBoolean", datetime: "dtDateTime", string: "dtString", variant: "dtVariant" }
const tools = new Set(["loginom_dock_node_apply", "loginom_dock_node_wait", "loginom_dock_node_resume",
  "loginom_dock_node_status", "loginom_dock_node_read"])
const deliveryTool = "loginom_dock_artifact_deliver"
const deliveryTools = new Set([deliveryTool, "loginom_dock_artifact_delivery_resume", "loginom_dock_artifact_delivery_status"])
const lgdSha256 = "f748f8652775e1173a34c91fe83c5ffe2d51f3b4985e2d612dbab5d086d18725"

function csvSettings(node: NodeXml) {
  return node.engine.CodePage === "65001" && node.engine.DelimiterChar === "," && (node.engine.DecimalSeparator ?? ".") === "."
}

// Compare the saved native settings independently of the Dock readback.
function engineSettings(contract: GenericNodeCase, node: NodeXml) {
  const { engine } = node
  if (contract.variant === "named")
    return engine.TailsAlignType === "tatMax" && engine.RowsPaddingType === "rptNone" &&
      node.output_columns?.find(c => c.Name === "MainCode")?.source === "Code" &&
      node.output_columns.find(c => c.Name === "AttachedCode")?.source === "Code_1"
  if (contract.variant === "diff") {
    const windows = engineItems(node, "SlidingColumns")
    return engine.IncompleteRecordsProcessing === "irpDeleteAdded" && windows.length === 2 &&
      windows.some(c => c.Name === "RowID" && c.History === "0" && c.Forecast === "0") &&
      windows.some(c => c.Name === "Value" && c.History === "1" && c.Forecast === "0")
  }
  if (contract.variant === "composite") {
    const keys = engineItems(node, "KeyColumns")
    if (engine.DisplayNamePrefix !== "Lookup" || keys.length !== 2 ||
      !["Code", "Zone"].every(name => keys.some(key => key.Main === name && key.Lookup === name))) return false
  }
  switch (contract.mode) {
    case "lag": return engine.IncompleteRecordsProcessing === "irpDeleteAll"
    case "positional": return engine.TailsAlignType === "tatMax" && engine.RowsPaddingType === "rptRepeat"
    case "left": return engine.UsePrefixes === "true" && engine.NamePrefix === "Ref"
    case "columns": return engine.ResultTableKind === "vdtrColumns"
    case "shares":
      return engine.RoundFormat === "rfNone" && engine.BalanceMethod === "bmNone" &&
        engine.ValueField === "Total" && engine.ItemField === "Item" && engine.ShareField === "Share" &&
        oneEngineItem(node, "KeyColumns", item => item.Total === "Group" && item.Support === "Group")
    case "pearson":
      return engine.CorrTypes === "caPirson" && sameList(engine.FirstSet?.trim().split(/\s+/), ["X", "Y"]) &&
        sameList(engine.SecondSet?.trim().split(/\s+/), ["Z", "W"])
    case "native": return engine.UseChecksum === "true"
    case "internal": {
      const methods = node.engine_children?.filter(child => child.tag === "MethodSettings") ?? []
      const method = methods[0]?.attributes
      return methods.length === 1 && method?.[xsiType] === "TBGBinningTileNumericMethodSettings" && method.Name === "X" &&
        method.UserTileCount === "2" && method.LowerLimit === "0" && method.UpperLimit === "20" &&
        method.RoundingLevel === "rlNoRound" && method.LowerLimitOpen === "false" && method.UpperLimitOpen === "false"
    }
    case "edit": {
      const extensionType = "TBGElimOutlierColumnDefExtension"
      const fields = node.input_column_extensions?.filter(ext => ext.attributes[xsiType] === extensionType) ?? []
      const field = fields[0]
      return engine.OrderedSample === "false" && fields.length === 1 && field?.field === "X" &&
        field.attributes.ModeOE === "oeSko" && field.attributes.DetectO === "1" && field.attributes.DetectE === "2" &&
        field.attributes.ActionOut === "aoMean" && field.attributes.ActionExtr === "aeMean"
    }
  }
}

function engineItems(node: NodeXml, collection: string) {
  return (node.engine_children ?? []).filter(child => child.tag === collection)
    .flatMap(child => child.children.filter(item => item.tag === "Item").map(item => item.attributes))
}

function oneEngineItem(node: NodeXml, collection: string, matches: (item: Record<string, string>) => boolean) {
  const items = engineItems(node, collection)
  return items.length === 1 && matches(items[0]!)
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

function calculatorSchema(source: NodeXml, variables: Field[]) {
  const items = engineItems(source, "Expressions")
  return source.type === "TBGCalcVariables" && items.length === variables.length && variables.every((variable, i) => {
    const item = items[i]
    return item?.Name === variable.name && item.DataType === xmlTypes[variable.type] &&
      item.DisplayName === variable.label && !!item.Expression?.trim()
  })
}

function sameNode(node: Evidence | undefined, ref: Evidence | undefined) {
  return ["node_id", "document_id", "workflow_id"].every(key => typeof node?.[key] === "string" && node[key].trim() && node[key] === ref?.[key])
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
type ExecutionEvidence = { nodes: Receipts; deliveries: Receipts }

function remoteFile(filename: string | undefined): filename is string {
  return typeof filename === "string" && filename.startsWith("/") && !filename.startsWith("//") &&
    path.posix.normalize(filename) === filename && !filename.endsWith("/")
}

function verifiedInput(deliveries: Receipts, execution: Receipts[number], destination: string | undefined, bytes: Uint8Array, lgd: boolean) {
  const { request, receipt } = execution
  const input = request.input.parameters?.source
  const rb = receipt.output.configuration.readback
  if (!remoteFile(destination) || rb.source?.source_path !== destination ||
    (lgd ? rb.kind !== "lgd_import" || input?.kind !== "verified_delivery" :
      rb.kind !== "text_import" || rb.source.first_line_as_title !== true || ![",", "Запятая"].includes(rb.format?.delimiter) ||
      input?.kind !== undefined && input.kind !== "verified_delivery") ||
    typeof input?.upload_operation_id !== "string" || !input.upload_operation_id ||
    typeof input.artifact_id !== "string" || !input.artifact_id) return false
  return verifiedDelivery(deliveries, execution, destination, bytes, input)
}

function verifiedDelivery(deliveries: Receipts, execution: Execution, destination: string, bytes: Uint8Array, input?: Evidence) {
  const { request } = execution
  const transfer = deliveries.findLast(({ receipt }) =>
    after(request, receipt) && (receipt.output.outcome ?? receipt.output.output)?.destination === destination)
  if (!transfer) return false
  const output = transfer.receipt.output.outcome ?? transfer.receipt.output.output
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
  return typeof transfer.request.input.artifact_id === "string" && !!transfer.request.input.artifact_id &&
    typeof output.upload_operation_id === "string" && !!output.upload_operation_id &&
    (!input || transfer.request.input.artifact_id === input.artifact_id && output.upload_operation_id === input.upload_operation_id) &&
    output.cleanup_complete === true && output.upload_completion_verified === true && output.bytes === bytes.length && output.sha256 === sha256 &&
    (input?.bytes === undefined || input.bytes === bytes.length) && (input?.sha256 === undefined || input.sha256 === sha256)
}

function verifiedExport(exporter: Receipts[number], upstream: NodeCall, owner: Evidence, sourceId: string,
  destination: string, bytes: Uint8Array, outputPort = 0) {
  const { request, receipt } = exporter
  const result = receipt.output, rb = result.configuration.readback
  const files = result.output?.file_artifacts, file = files?.[0]
  const inputs = request.input.inputs
  const linked = Array.isArray(inputs) && inputs.length === 1 && inputs[0]?.input === 0 && inputs[0].output === outputPort &&
    sameNode(inputs[0].source, { ...owner, node_id: sourceId })
  return after(request, upstream) && sameNode(result.node, { ...owner, node_id: result.node.node_id }) &&
    (linked || request.input.target.kind === "existing" && Array.isArray(inputs) && inputs.length === 0) &&
    request.input.mode === "delimited" && rb.kind === "text_export" && rb.destination === destination &&
    (request.input.parameters?.destination === undefined || request.input.parameters.destination === destination) &&
    !rb.file_name_variable && !request.input.parameters?.file_name_variable &&
    result.output?.status === "complete" && result.output.execution_id === result.execution.execution_id &&
    Array.isArray(files) && files.length === 1 && file?.destination === destination &&
    file.execution_id === result.execution.execution_id &&
    (file.freshness_basis === "native_absence_check_and_completed_execution" ||
      file.freshness_basis === "explicit_replace_and_completed_native_execution") &&
    file.bytes === bytes.length && file.sha256 === new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
}

function executionEvidence(raw: string, sessionId: string): ExecutionEvidence | undefined {
  try {
    const events = readNodeEvents(raw, { sessionId, tools: new Set([...tools, ...deliveryTools]) })
    const nodes = operationReceipts({ ...events, calls: events.calls.filter(call => tools.has(call.tool)) })
    const deliveries = operationReceipts({ ...events, calls: events.calls.filter(call => deliveryTools.has(call.tool)) },
      call => call.tool === deliveryTool, call => (call.output.outcome ?? call.output.output)?.status === "SUCCEEDED")
    if (nodes.failures.length || deliveries.failures.length) return
    const bound = (receipts: Receipts) => receipts.filter(({ request, receipt }) => request.input.operation_id?.trim() &&
      request.input.operation_id === receipt.input.operation_id && (request === receipt || after(receipt, request)))
    return { nodes: bound(nodes.receipts), deliveries: bound(deliveries.receipts) }
  } catch {
    return
  }
}

function appliedExecution(receipts: Receipts | undefined, id: string | undefined, type: string) {
  if (!id) return
  const pair = receipts?.findLast(({ request, receipt }) => request.tool.endsWith("node_apply") &&
    receipt.output.node?.node_id === id && receipt.output.configuration?.status === "applied")
  if (pair && executionRequest(pair, id)?.target?.type === type) return pair
}

function matchingExecutions(receipts: Receipts | undefined, id: string | undefined) {
  return (receipts ?? []).flatMap(pair => {
    const input = executionRequest(pair, id)
    return input ? [{ pair, input }] : []
  })
}

function executionRequest(applied: Receipts[number], id: string | undefined) {
  if (!id || !applied.request.tool.endsWith("node_apply")) return
  const request = applied.request.input, result = applied.receipt.output, node = result.node
  if (node?.node_id === id && result.configuration?.status === "applied" && request.finish === "execute" &&
    request.document_id === node.document_id && request.workflow_ref?.workflow_id === node.workflow_id &&
    (request.target?.kind === "new" || request.target?.kind === "existing" && sameNode(node, request.target.ref)) &&
    sameNode(node, result.configuration.readback?.node) && result.execution?.status === "completed" &&
    typeof result.execution.execution_id === "string" && result.execution.execution_id.trim()) return request
}

function readProof(evidence: ExecutionEvidence | undefined, contract: NativeOperation, target: NodeXml, tables: TableRead[], source?: NodeXml) {
  const applied = appliedExecution(evidence?.nodes, target.id, contract.type)
  if (!evidence || !applied) return
  try {
    const request = applied.request.input, result = applied.receipt.output, node = result.node, rb = result.configuration.readback
    const execution = result.execution.execution_id
    if (request.mode !== contract.mode || !nativeSettings(contract, rb, target, execution, source)) return
    const reads = tables.map((table, index) => evidence.nodes.find(pair => {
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
    if (codes.length !== 2 || codes.some((field: Evidence) => field.source_name !== (field.name === "MainCode" ? "Code" : "Code_1")) ||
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

type Execution = Receipts[number]
type Stages = Record<string, NodeXml>

async function validateNativeCase(taskDir: string, attemptDir: string, id: string, spec: NativeNodeCase, sessionId: string, packagePath?: string) {
  const acceptance = await loadAcceptance(taskDir)
  const types = spec.acceptance.types ?? [...new Set(Object.values(spec.stages).map(stage => stage.engine))]
  if (acceptance.linked_nodes === !!spec.acceptance.unlinked ||
    acceptance.path.from !== spec.acceptance.from || acceptance.path.to !== spec.acceptance.to ||
    types.length !== acceptance.required_type_fragments.length ||
    !types.every(type => acceptance.required_type_fragments.includes(type)) ||
    !sameList(acceptance.inputs?.suffixes ?? [], [spec.input?.file, spec.additionalInput?.file].filter(Boolean)))
    throw Error("acceptance.json differs from native case")

  const artifactDir = path.join(attemptDir, "artifact")
  const fail = (...failures: string[]) => ({ errors: [], failures })
  if (!await Bun.file(path.join(artifactDir, "package.lgp")).exists()) return fail("missing artifact/package.lgp")
  const xml = await readNodeXml(artifactDir, true)
  if ("invalid" in xml) return fail(`package: ${xml.invalid}`)
  const nestedScopes = new Set((xml.model_units ?? []).map(unit => unit.scope))
  const rootNodes = xml.nodes.filter(node => !nestedScopes.has(node.scope))
  const rootLinks = xml.links.filter(link => !nestedScopes.has(link.scope))
  const serviceLinks = xml.service_links ?? []
  const linkedServices = (xml.service_nodes ?? []).flatMap(node => node.id && node.type &&
    [...rootLinks, ...serviceLinks].some(link => link.scope === node.scope &&
      (link.source.NodeGuid === node.id || link.target.NodeGuid === node.id)) ? [{ ...node, id: node.id, type: node.type }] : [])
  const sourceRole = spec.stages.source ? "source" : "target"
  const expectedStages = spec.input ? { ...spec.stages, [sourceRole]: { ...spec.stages[sourceRole]!, inputFile: spec.input.file } } : spec.stages
  const stages = matchNativeGraph([...rootNodes, ...linkedServices], [...rootLinks, ...serviceLinks], expectedStages, spec.links)
  if (!stages || new Set(Object.values(stages).map(node => node.scope)).size !== 1)
    return fail("graph: native classes, scopes or port links differ")
  if (!validateModelUnits(id, xml, stages)) return fail("graph: invalid model boundary or loop body")

  const eventsFile = Bun.file(path.join(attemptDir, "events.jsonl"))
  const rawEvents = await eventsFile.exists() ? await eventsFile.text() : ""
  const evidence = executionEvidence(rawEvents, sessionId)
  if (!evidence) return fail("events: matching native settings, completed execution and full typed read required")
  const runs: Record<string, Execution> = {}
  for (const [role, stage] of Object.entries(spec.stages)) {
    if (!stage.type || stage.type === "variables.user") continue
    const node = stages[role]!
    const run = appliedExecution(evidence.nodes, node.id, stage.type)
    if (!run || run.request.input.mode !== stage.mode || !observedSettings(run, stage))
      return fail(`events: completed native ${role} (${stage.type}) execution and settings required`)
    runs[role] = run
  }
  const main = spec.resultSource ?? (stages.columns ? "columns" : "target")
  const mainRun = runs[main]!
  if (!Object.values(runs).every(run => sameNode(run.receipt.output.node, { ...mainRun.receipt.output.node, node_id: run.receipt.output.node.node_id })))
    return fail("events: native executions must belong to one document and workflow")
  for (const [from, to, kind, output, input] of spec.links) {
    // The Detailed export occurs during the first execution. The database reference does not execute.
    if (!runs[from] || !runs[to] || to === "detailed") continue
    if (!linkedExecution(runs[from]!, runs[to]!, kind, output, input))
      return fail(`events: execution is not linked to the saved ${from} → ${to} route`)
  }
  if (spec.input && !await checkNativeInput(taskDir, stages[sourceRole]!, runs[sourceRole]!, evidence, spec.input) ||
    spec.additionalInput && !await checkNativeInput(taskDir, stages.second!, runs.second!, evidence, spec.additionalInput))
    return fail("inputs: saved source, file delivery or import settings differ")
  if (id === "integration-restrequest-local") {
    const interval = restSimulationInterval(rawEvents, sessionId, runs.target!)
    if (!interval || !await restNetworkDenied(attemptDir, sessionId, runs.target!, interval))
      return fail("events: REST simulation requires attempt-bound external network denial")
  }

  const oracle = await Bun.file(path.join(taskDir, "oracle.csv")).text()
  const nullMarker = spec.exportFormat?.nullMarker ?? spec.resultNullMarker ?? "?"
  const mainRead = tableReceipt(evidence, mainRun, stages[main]!, spec.fields, oracle, spec.port ?? 0, spec.realTolerances, nullMarker)
  if (!mainRead) return fail("events: complete, ordered native read on the saved output port required")
  const context = { id, taskDir, artifactDir, packagePath, stages, runs, evidence, spec, oracle, mainRead }
  try {
    if (!await verifyCaseSettings(context)) return fail("events/XML: case settings or required execution sequence differ")
  } catch {
    return fail("events/XML: incomplete or malformed case evidence")
  }
  if (!await nativeTextExport(context, "result", mainRun, mainRead, spec.port ?? 0))
    return fail("export: completed native export at the saved destination and matching fresh CSV bytes required")
  const csv = await checkOracle({ dir: taskDir, oracle: "oracle.csv", oracleTolerance: 0 }, artifactDir,
    { columns: spec.fields, ordered: true, delimiter: spec.exportFormat?.delimiter ?? ",", realTolerances: spec.realTolerances,
      exactBytes: spec.exportFormat?.exactBytes })
  return fail(...(csv.passed ? [] : [`result: ${csv.error}`]))
}

type NativeContext = {
  id: string
  taskDir: string
  artifactDir: string
  packagePath?: string
  stages: Stages
  runs: Record<string, Execution>
  evidence: ExecutionEvidence
  spec: NativeNodeCase
  oracle: string
  mainRead: Execution
}

function readback(run: Execution | undefined): Evidence {
  return run?.receipt.output.configuration?.readback ?? {}
}

function observedSettings(run: Execution, stage: NodeStage) {
  const rb = readback(run)
  if (stage.type === "programming.javascript")
    return rb.scope === "observed_after_verified_finish" && rb.values_are === "independent_owned_source_readback"
  if (["variables.user", "variables.column_union"].includes(stage.type))
    return rb.scope === "observed_after_verified_finish" && rb.values_are === "observed_ui_values" ||
      stage.type === "variables.user" && rb.values_are === "independent_owned_user_variables" && rb.scope === "observed_after_verified_finish"
  return rb.scope === "observed_before_verified_finish" && rb.values_are === "observed_ui_values"
}

function linkedExecution(upstream: Execution, downstream: Execution, kind = "data", output = 0, input = 0) {
  if (!after(downstream.request, upstream.receipt)) return false
  // Existing targets can execute using their persisted links. New ones must name each source.
  const request = downstream.request.input, links = kind === "variables" ? request.variable_inputs : request.inputs
  if (kind === "connection") return true
  return Array.isArray(links) && links.some(link => link.input === input && link.output === output &&
    sameNode(link.source, upstream.receipt.output.node)) ||
    request.target.kind === "existing" && (links === undefined || Array.isArray(links) && !links.length)
}

function boundReads(evidence: ExecutionEvidence, run: Execution) {
  const { output: applied } = run.receipt
  return [run, ...evidence.nodes.filter(({ request, receipt }) => request.tool.endsWith("node_read") &&
    request.input.source_operation_id === run.request.input.operation_id && after(request, run.receipt) &&
    sameNode(applied.node, receipt.output.node) && receipt.output.execution?.status === "completed" &&
    receipt.output.execution.execution_id === applied.execution.execution_id)]
}

function tableReceipt(evidence: ExecutionEvidence, run: Execution, node: NodeXml, columns: NativeNodeCase["fields"],
  oracle: string, index = 0, realTolerances?: Record<string, number>, nullMarker = "?") {
  const guid = nativePort(node, "output", "data", index)
  if (!guid) return
  return boundReads(evidence, run).find(({ request, receipt }) => {
    try {
      if (!(request.input.read?.ports ?? []).includes(index)) return false
      const execution = receipt.output.execution.execution_id, output = receipt.output.output
      const ports: Evidence[] = output?.ports?.filter((item: Evidence) => item.port === index) ?? []
      const port = ports[0]
      if (output?.status !== "complete" || output.execution_id !== execution || ports.length !== 1 ||
        !port || port.port_guid !== guid || port.fresh !== true || port.execution_id !== execution ||
        port.precision?.numbers_verified !== true || port.precision.limitations?.some((reason: string) =>
          port.exact_table?.complete !== true || !["no_server_snapshot", "unobserved_aba_risk"].includes(reason)) ||
        port.sample_complete !== true || !Array.isArray(port.sample) || port.sample.length !== port.row_count || port.sample_rows !== port.row_count) return false
      const names = Object.keys(columns)
      if (!Array.isArray(port.schema) || port.schema.length !== names.length ||
        names.some((name, i) => port.schema[i]?.name !== name || port.schema[i].index !== i ||
          port.schema[i].type !== (columns[name] === "json" ? "string" : columns[name]))) return false
      const xmlFields = node.output_schemas?.find(schema => schema.socket.Guid === guid)?.columns ??
        (index === 0 ? node.output_columns : undefined)
      if (xmlFields?.length && (xmlFields.length !== names.length || names.some((name, i) =>
        xmlFields[i]?.Name !== name || xmlFields[i]?.DataType !== xmlTypes[columns[name] === "json" ? "string" : columns[name]!])))
        return false
      const rows = port.sample.map((row: Evidence[], i: number) => {
        if (!Array.isArray(row) || row.length !== names.length) throw Error("incomplete row")
        return row.map((cell, j) => {
          const field = columns[names[j]!]!
          const type = field === "variant"
            ? Object.hasOwn(columns, "Kind") ? row[names.indexOf("Kind")]?.value?.toString() === "4" ? "integer" : "real"
              : i === 0 ? "real" : "string"
            : field === "json" ? "string" : field
          return nativeCell(cell, field === "json" ? "string" : field, type, nullMarker)
        })
      })
      return compareCsv(oracle, csvText([names, ...rows]), 0, { columns, ordered: true, delimiter: ",", realTolerances }).passed
    } catch {
      return false
    }
  })
}

function nativeCell(cell: Evidence, columnType: string, valueType: string, nullMarker = "?") {
  if (cell.type !== columnType || columnType === "variant" && cell.cell_type !== valueType) throw Error("cell type")
  if (cell.is_null === true && cell.value === null) return nullMarker
  const value = cell.value
  if (cell.is_null !== false || value == null || value === nullMarker) throw Error("invalid cell")
  if (valueType === "boolean" && typeof value === "boolean") return value ? "True" : "False"
  if (valueType === "integer" && (Number.isSafeInteger(value) || typeof value === "string" && /^-?\d+$/.test(value))) return String(value)
  if (valueType === "real" && (Number.isFinite(value) || cell.precision === "exact_native" &&
    typeof value === "string" && value === cell.decimal && Number.isFinite(Number(value)))) return String(value)
  if (valueType === "datetime" && typeof value === "string") return value.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.000)?$/, "$1 $2")
  if (valueType === "string" && typeof value === "string") return value
  throw Error("invalid typed value")
}

function csvText(rows: string[][]) {
  return rows.map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(",")).join("\n")
}

async function checkNativeInput(taskDir: string, source: NodeXml, run: Execution, evidence: ExecutionEvidence, input: NonNullable<NativeNodeCase["input"]>) {
  const filename = source.engine.FileName, rb = readback(run)
  if (!remoteFile(filename) || !matchesInputFile(filename, input.file)) return false
  const bytes = await Bun.file(path.join(taskDir, "inputs", input.file)).bytes()
  if (!input.fields) {
    return rb.kind === "excel_import" && rb.source?.source_path === filename &&
      rb.source.sheet === "Sales 2026" && rb.source.sheet_method === "По имени" && rb.source.header_rows === 1 && rb.source.whole_sheet === true &&
      verifiedDelivery(evidence.deliveries, run, filename, bytes, run.request.input.parameters?.source)
  }
  const marker = input.nullMarker ?? "?"
  if (input.nullMarker !== undefined &&
    (source.engine.ValueNull !== marker || !['"', undefined].includes(source.engine.TextQualifier) ||
      source.engine.FirstLineAsTitle === "false" || !['.', 'Точка (.)'].includes(rb.format?.decimal_separator) ||
      !['"', 'Двойная кавычка (")'].includes(rb.format?.text_qualifier) || rb.format?.null_marker !== marker)) return false
  return csvSettings(source) && (source.engine.ValueNull ?? "?") === marker &&
    source.columns.length === Object.keys(input.fields).length && Object.entries(input.fields).every(([name, type], i) => {
      const col = source.columns[i]
      return col?.Name === name && col.DataType === xmlTypes[type] && col.UsageType === "utActive"
    }) && verifiedInput(evidence.deliveries, run, filename, bytes, false)
}

function attemptFile(destination: string | undefined, packagePath: string | undefined, suffix: string): destination is string {
  return remoteFile(destination) && remoteFile(packagePath) && packagePath.endsWith(".lgp") &&
    destination === packagePath.slice(0, -4) + suffix
}

async function nativeTextExport(ctx: NativeContext, role: string, upstream: Execution, read: Execution, port: number, suffix = ".result.csv") {
  const node = ctx.stages[role]!, run = ctx.runs[role]!, destination = node.engine.FileName
  const format = ctx.spec.exportFormat
  const delimiter = format?.delimiter ?? ","
  const nullMarker = format?.nullMarker ?? ctx.spec.resultNullMarker ?? "?"
  if (node.engine.CodePage !== "65001" || node.engine.DelimiterChar !== delimiter ||
    (node.engine.DecimalSeparator ?? ".") !== "." || node.engine.CaptionType !== "ctUseColumnNames" ||
    (node.engine.ValueNull ?? "?") !== nullMarker || !attemptFile(destination, ctx.packagePath, suffix)) return false
  if (format && !typedTextExport(node, readback(run), ctx.spec.fields, format)) return false
  const file = Bun.file(path.join(ctx.artifactDir, "results", path.posix.basename(destination)))
  if (!await file.exists()) return false
  return verifiedExport(run, read.receipt, upstream.receipt.output.node,
    upstream.receipt.output.node.node_id, destination, await file.bytes(), port) &&
    (suffix === ".result.csv" || compareCsv(ctx.oracle, await file.text(), 0, {
      columns: ctx.spec.fields, ordered: true, delimiter: ",", realTolerances: ctx.spec.realTolerances,
    }).passed)
}

function validateModelUnits(id: string, xml: PackageXml, stages: Stages) {
  const variable = id === "control-supernode-vars", loop = id === "control-loop-collect"
  const units = xml.model_units ?? []
  if (!variable && !loop) return units.length === 0
  const body = stages[variable ? "target" : "body"]!, unit = units[0]
  if (units.length !== 1 || !unit || unit.owner_node_id !== body.id || unit.parent_scope !== body.scope) return false
  if (loop) {
    const target = stages.target!
    if (!target.referenced_vendor_guid || target.base_node_guid !== body.id ||
      target.component?.LoopKind !== "lkGroupProcessing" ||
      target.component.GroupDataSourceSocketGuid !== nativePort(body, "input")) return false
  }
  const boundary = unit.service_nodes.flatMap(node => node.id && node.type && ["TBGModelInputComponent", "TBGModelOutputComponent"].includes(node.type) ? [{ ...node, id: node.id, type: node.type }] : [])
  const inner = matchNativeGraph([...xml.nodes.filter(node => node.scope === unit.scope), ...boundary],
    [...xml.links.filter(link => link.scope === unit.scope), ...unit.service_links], {
      in: { engine: "TBGModelInputComponent", type: "", mode: "" },
      out: { engine: "TBGModelOutputComponent", type: "", mode: "" },
      calculator: { engine: "TBGCalcData", type: "", mode: "" },
      ...(variable ? { columns: { engine: "TBGVariablesToDataEngine", type: "", mode: "" } } : {}),
    }, variable ? [["in", "columns", "variables"], ["in", "calculator", "variables"], ["columns", "calculator"], ["calculator", "out"]]
      : [["in", "calculator"], ["calculator", "out"]])
  if (!inner) return false
  const kind = variable ? "variables" : "data"
  const input = nativePort(body, "input", kind), output = nativePort(body, "output")
  return !!input && !!output && input === nativePort(inner.in!, "output", kind) &&
    output === nativePort(inner.out!, "input") &&
    (!variable || inner.columns?.engine.ResultTableKind === "vdtrColumns") &&
    oneEngineItem(inner.calculator!, "Expressions", item => item.Name === (variable ? "Skip" : "LastIndex") &&
      item.DataType === "dtInteger" && whitespaceFree(item.Expression) === (variable ? "Var.Page*Var.Limit" : "Skip+Limit-1"))
}

function whitespaceFree(input: unknown) {
  return typeof input === "string" ? input.replace(/\s/g, "") : undefined
}

async function verifyCaseSettings(ctx: NativeContext) {
  const { id, stages, runs, evidence, spec } = ctx
  const target = stages.target!, rb = readback(runs.target)
  switch (id) {
    case "imports-text-delimited":
    case "exports-text-formatted":
      return true // Input, full read and formatted export are checked on the common path.
    case "integration-restrequest-local":
      return verifyLocalRest(ctx)
    case "datamining-assnrules-basket":
      return rb.kind === "assn_rules" && rb.transaction_field === "Transaction" && rb.item_field === "Item" &&
        rb.min_support_pct === 50 && rb.min_confidence_pct === 75 && rb.min_lift === 0 && rb.max_items === 2 &&
        rb.singletons === true && rb.consequence_limit === 1 && rb.exclude_support_above_pct === null &&
        trainedOnInput(rb, runs.target!.receipt.output.execution.execution_id, stages.source) &&
        sortingKeys(readback(runs.sorted), [["Item_0_A", "ASC"], ["Item_0_C", "ASC"]])
    case "datamining-clustering-kmeans": {
      const joined = readback(runs.joined), label = readback(runs.label)
      return rb.kind === "clustering" && rb.clusters === 2 && rb.seed === 42 && rb.normalization === "none" &&
        sameList(rb.features, ["X", "Y"]) &&
        trainedOnInput(rb, runs.target!.receipt.output.execution.execution_id, stages.source) &&
        joined.kind === "join" && isDeepStrictEqual(joined.keys, [{ left: "Cluster", right: "Cluster" }]) &&
        label.kind === "calculator" && label.expressions?.some((field: Evidence) =>
          field.name === "ClusterLabel" && field.type === "string" && !field.intermediate) &&
        sortingKeys(readback(runs.sorted), [["RowID", "ASC"]])
    }
    case "datamining-logregression-fit":
      return rb.kind === "log_regression" && rb.target_field === "Target" && rb.event === "yes" &&
        sameList(rb.input_fields, ["X"]) && rb.threshold === 0.75 && rb.intercept === true && rb.epsilon === 1e-10 &&
        rb.normalization === "none" && rb.regularization === undefined && rb.selection === undefined &&
        rb.weight_field === undefined && rb.validation === "none" && rb.train_percent === 100 &&
        rb.calibration === "train" && trainedOnInput(rb, runs.target!.receipt.output.execution.execution_id, stages.source)
    case "research-factoranalysis-pca": {
      const summed = readback(runs.summed)
      return rb.kind === "factor_analysis" && rb.factors === 2 && rb.rotation === "none" && rb.output_factors === undefined &&
        sameList(rb.features, ["X", "Y"]) &&
        trainedOnInput(rb, runs.target!.receipt.output.execution.execution_id, stages.source) &&
        readback(runs.squared).kind === "calculator" && summed.kind === "grouping" &&
        sameList(summed.measures?.map((field: Evidence) => field.functions), [1, 1]) &&
        readback(runs.shares).kind === "calculator"
    }
    case "research-duplicates-detect":
      return rb.kind === "duplicates" &&
        sameList(rb.fields?.filter((field: Evidence) => field.usage_type === 3).map((field: Evidence) => field.name), ["ItemKey"]) &&
        sameList(rb.fields?.filter((field: Evidence) => field.usage_type === 4).map((field: Evidence) => field.name), ["Status"]) &&
        sortingKeys(readback(runs.sorted), [["RowId", "ASC"]])
    case "transform-calculator-formula": {
      const formula = "Qty * UnitPrice - Discount"
      return calculatorField(rb, "NetAmount", "real", formula) &&
        oneEngineItem(target, "Expressions", item => item.Name === "NetAmount" && item.DataType === xmlTypes.real &&
          item.Replaced !== "true" && item.Intermediate !== "true" && formulaMatches(item.Expression, formula))
    }
    case "transform-grouping-agg": {
      const savedFields = (usage: string) => target.columns.filter(col => col.UsageType === usage)
        .map(col => col.InputColumnInfoName ?? col.Name)
      const [amount, ...extraAmount] = (target.input_column_extensions ?? []).filter(ext =>
        ext.field === "Amount" && ext.attributes[xsiType] === "TBGGroupDataColumnDefExtension")
      const savedFunctions = amount?.attributes.GroupFunctions?.trim().split(/\s+/).sort()
      return rb.kind === "grouping" && sameList(rb.group_by?.map((field: Evidence) => field.name), ["Region"]) &&
        isDeepStrictEqual(rb.measures?.map((field: Evidence) => [field.name, field.functions]), [["Amount", 31]]) &&
        rb.options?.pedSortResult?.value === true && target.engine.SortedResult === "true" &&
        sameList(savedFields("utGroup"), ["Region"]) && sameList(savedFields("utValue"), ["Amount"]) &&
        extraAmount.length === 0 && sameList(savedFunctions, ["gdAvg", "gdCount", "gdMax", "gdMin", "gdSum"])
    }
    case "transform-join-left":
      return rb.kind === "join" && rb.mode === "left" && rb.case_sensitive === true && rb.include_joined_keys === false &&
        isDeepStrictEqual(rb.keys, [{ left: "LKey", right: "RKey" }]) &&
        sortingKeys(readback(runs.sorted), [["LeftId", "ASC"], ["RightId", "ASC"]])
    case "preprocessing-missingvalues-impute":
      return rb.kind === "missing_values" && rb.ordered === false && rb.max_nulls_percent === 100 &&
        target.engine.MaxNullsPercent === "100" &&
        isDeepStrictEqual(rb.fields?.filter((field: Evidence) => field.used)
          .map((field: Evidence) => [field.name, field.method, field.value ?? null]),
        [["Amount", "mean", null], ["Count", "zero", null], ["Label", "constant", "unknown"]])
    case "transform-datetime-parts":
      return rb.kind === "date_time" && dateTimeParts(rb) &&
        calculatorField(readback(runs.delta), "DayDelta", "integer", "EndDay - StartDay")
    case "transform-rowfilter-range": {
      const condition = (name: string, type: string, operator: string, value?: string | number) => ({
        field: { kind: "input_field", name }, type, operator, ...(value === undefined ? {} : { value }),
        ...(type === "string" ? { case_sensitive: true } : {}),
      })
      const expected = [
        [condition("Region", "string", "=", "North"), condition("Amount", "real", ">=", 10.5), condition("Amount", "real", "<", 20.5)],
        [condition("Region", "string", "=", "Review"), condition("Amount", "real", "is_null")],
      ]
      return rb.kind === "row_filter" && isDeepStrictEqual(rb.groups, expected)
    }
    case "transform-union-stack":
      return rb.kind === "union" && rb.prefixes?.enabled === false && isDeepStrictEqual(rb.tables, [{
        port: 1, fields: ["Value", "Code", "BatchID"].map(name => ({ source: name, main: name })),
      }])
    case "transform-collapse-metrics":
      return rb.kind === "collapse" && rb.ignore_empty === true && target.engine.SkipNullCases === "true" &&
        sameList(rb.information?.map((field: Evidence) => field.name), ["RowID"]) &&
        sameList(rb.transposed?.map((field: Evidence) => field.name), ["Faults", "Count", "Drift"]) &&
        outputSources(rb, [["RowID", "RowID"], ["Metric", "Names"], ["Reading", "Values"], ["Kind", "DataTypes"]])
    case "transform-fieldparams-cast":
      return rb.kind === "field_parameters" &&
        outputSources(rb, [["Station", "station_code"], ["Units", "measured_units"], ["RowID", "id"]])
    case "transform-replacement-map":
      return verifyReplacement(ctx, rb)
    case "transform-sorting-multi":
      return rb.comparison?.mode === "binary" && target.engine.LocaleAware !== "true" &&
        sortingKeys(rb, [["Batch", "ASC"], ["Priority", "DESC"], ["RowID", "ASC"]]) &&
        isDeepStrictEqual(engineItems(target, "SortingColumns")?.map(field =>
          [field.Name, field.SortDirection ?? "sdAsc"]), [["Batch", "sdAsc"], ["Priority", "sdDesc"], ["RowID", "sdAsc"]])
    case "imports-excel-sheet":
      // The exact sheet and complete output are checked at the input and read.
      return rb.source.sheet_method === "По имени" && (!target.engine.SheetName || target.engine.SheetName === "Sales 2026")
    case "programming-python-calc":
    case "programming-javascript-calc": {
      const language = id === "programming-python-calc" ? "python" : "javascript"
      const code = target.engine.Code ?? target.engine_children?.find(child => child.tag === "Code")?.text
      const hash = language === "python" ? rb.source_sha256 : rb.source?.sha256
      const columns: Evidence[] = rb.columns
      return rb.kind === language && rb.schema_mode === "declared" && typeof code === "string" && !!code.trim() &&
        hash === new Bun.CryptoHasher("sha256").update(code.replace(/\r\n?/g, "\n")).digest("hex") &&
        Array.isArray(columns) && columns.length === Object.keys(spec.fields).length &&
        Object.entries(spec.fields).every(([name, type], i) => columns[i]?.name === name && columns[i]?.type === type)
    }
    case "research-autocorrelation-lags":
      return target.engine.LagCount === "8" && target.engine.DomainCalc === "dcTime" &&
        rb.kind === "auto_correlation" && rb.field === "X" && rb.domain === "time" &&
        rb.lag_count === 8 && rb.pacf === false && rb.output_port === 0
    case "research-quality-metrics":
      return target.engine.MaxNullsPercent === "50" && rb.kind === "quality" && rb.mode === "profile" &&
        isDeepStrictEqual(rb.fields?.map((field: Evidence) => [field.name, field.type, field.data_kind]),
          [["Value", "integer", "Непрерывный"], ["Note", "string", "Дискретный"]])
    case "preprocessing-smoothing-ma": {
      const [field, ...extra] = (target.input_column_extensions ?? []).filter(ext => ext.attributes[xsiType] === "TBGSmoothingDefExtension")
      return rb.kind === "smoothing" && rb.smoothing?.length === 1 && rb.output_port === 0 &&
        rb.smoothing[0]?.field === "X" && rb.smoothing[0].family === "daubechies" && rb.smoothing[0].order === 1 &&
        rb.smoothing[0].depth === 1 && rb.smoothing[0].boundary === "symmetric" && field?.field === "X" && !extra.length
    }
    case "datamining-linregression-fit":
      return rb.kind === "lin_regression" && rb.mode === "enter" && rb.intercept === true && rb.normalization === "none" &&
        rb.target_field === "Y" && sameList(rb.input_fields, ["X"]) && rb.regularization === undefined &&
        trainedOnInput(rb, runs.target!.receipt.output.execution.execution_id, stages.source)
    case "preprocessing-coarseclasses-apply":
      return verifyCoarseClasses(ctx)
    case "trees-to-table-flat":
    case "trees-to-json-compact":
      return verifyTree(ctx)
    case "variables-calculator-expr":
    case "variables-replace-subset":
    case "variables-from-table-row":
    case "variables-colunion-multi":
      return verifyVariables(ctx)
    case "exports-lgd-roundtrip":
      return verifyLgd(ctx)
    case "exports-excel-numeric":
      return verifyWorkbook(ctx)
    case "imports-database-sqlite":
      return verifySqlite(ctx)
    case "control-supernode-vars": {
      const params = await Bun.file(path.join(ctx.taskDir, "inputs/params.json")).json()
      return rb.kind === "supernode" && rb.boundary?.input?.kind === "variables" && rb.boundary.input.name === "Params" &&
        rb.boundary.input.label === "Параметры" && rb.boundary.input.port_guid === nativePort(target, "input", "variables") &&
        rb.boundary.output?.kind === "table" && rb.boundary.output.name === "Answers" && rb.boundary.output.label === "Ответы" &&
        isDeepStrictEqual(rb.boundary.input.definitions?.map((field: Evidence, i: number) =>
          [field.index, field.name, field.label, field.type, field.value, field.is_null]),
          params.map((param: Evidence, i: number) => [i, param.name, param.name, param.type, param.value, false])) &&
        new Set(rb.boundary.input.definitions.map((field: Evidence) => field.id)).size === params.length
    }
    case "control-loop-collect":
      return rb.kind === "loop" && rb.mode === "group_rows" && rb.group_size === 1 &&
        rb.parallel === false && rb.iteration_identifiers === false && rb.ignore_errors === false && rb.save_configuration === false &&
        rb.input_port?.guid === nativePort(target, "input") && rb.body?.ref?.node_id === stages.body?.id &&
        sameNode(rb.body?.ref, { ...runs.target!.receipt.output.node, node_id: stages.body?.id })
    case "control-condition-branch":
      return verifyCondition(ctx)
    default:
      return false
  }
}

async function verifyCoarseClasses(ctx: NativeContext) {
  const { runs, stages, evidence, taskDir } = ctx
  const applied = runs.target!, source = stages.source!, rb = readback(applied)
  const previous = matchingExecutions(evidence.nodes, source.id).map(item => item.pair).find(run => {
    const filename = readback(run).source?.source_path
    return remoteFile(filename) && matchesInputFile(filename, "train.csv") && sameNode(run.receipt.output.node, runs.source!.receipt.output.node)
  })
  const trained = matchingExecutions(evidence.nodes, stages.target!.id).find(({ pair, input }) =>
    input.target.type === "preprocessing.coarse_classes" && input.mode === "internal" && previous &&
    sameNode(pair.receipt.output.node, applied.receipt.output.node) && linkedExecution(previous, pair) &&
    after(runs.source!.request, pair.receipt))
  if (!previous || !trained) return false
  const training = readback(trained.pair), expected = training.training
  const settings = (rb: Evidence) => rb.kind === "coarse_classes" && rb.input_field === "Segment" &&
    rb.target_field === "Target" && rb.event_value === "yes" && rb.partition === "automatic" &&
    rb.min_class_percent === 5 && rb.max_classes === 2 && rb.uniformity_percent === 0 && rb.state === "materialized"
  return settings(rb) && settings(training) && expected?.status === "trained" && rb.training?.status === "not_requested" &&
    trainedOnInput(training, trained.pair.receipt.output.execution.execution_id, source) &&
    expected.model?.state === "materialized" && Array.isArray(training.classes) && training.classes.length === 2 &&
    isDeepStrictEqual(expected.model.classes, training.classes) && isDeepStrictEqual(rb.classes, training.classes) &&
    rb.total_iv === expected.model.total_iv && rb.total_iv === training.total_iv &&
    verifiedInput(evidence.deliveries, previous, readback(previous).source.source_path,
      await Bun.file(path.join(taskDir, "inputs/train.csv")).bytes(), false)
}

async function verifyTree(ctx: NativeContext) {
  const { id, runs, stages, evidence } = ctx
  const origin = runs.tree!, guid = nativePort(stages.tree!, "output", "tree")
  const rb = readback(origin), target = readback(runs.target)
  if (rb.kind !== "json_to_tree" || rb.json_field !== "Document" || rb.auto_structure !== true || rb.root_mode !== "auto" ||
    stages.tree!.engine.BuildTreeAuto !== "true" || !guid) return false
  const jsonOutput = id === "trees-to-json-compact"
  const rootFields: Record<string, string> = jsonOutput ? { batch: "integer", approved: "boolean" } : { id: "integer", active: "boolean" }
  const itemFields: Record<string, string> = jsonOutput
    ? { code: "string", weight: "real", ok: "boolean", note: "string" }
    : { sku: "string", qty: "integer", price: "real", note: "string" }
  const [[, document] = []] = await fixtureRows(ctx.taskDir, "documents.csv")
  if (!document) return false
  // Bun supplies the JSON token for primitive values. Read integers from that token,
  // since the reviver's JS Number may already have rounded an Int64.
  const expected = JSON.parse(document, (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && /^-?\d+$/.test(context?.source ?? "") ? context?.source : value)
  const read = boundReads(evidence, origin).find(({ request, receipt }) => {
    const output = receipt.output.output, execution = receipt.output.execution.execution_id
    const ports: Evidence[] = output?.ports?.filter((p: Evidence) => p.port === 0) ?? []
    const port = ports[0], tree = port?.tree
    return request.input.read?.ports?.includes(0) && output?.status === "complete" && output.execution_id === execution &&
      ports.length === 1 && port?.port_guid === guid && port.port_kind === "tree" && port.fresh === true &&
      port.execution_id === execution && port.sample_complete === true && tree?.complete === true &&
      nativeTreeMatches(tree, expected, rootFields, itemFields)
  })
  if (!read || !after(runs.target!.request, read.receipt)) return false
  if (jsonOutput) return target.kind === "tree_to_json" && target.exclude_root === true &&
    target.pretty === false && target.keys === "names" && target.multi_row === false && target.datetime === "iso8601"
  return target.kind === "tree_to_table" && target.repeat_parents === false && target.composite_names === false &&
    target.composite_labels === false && sameList(target.global_index_paths ?? [], []) &&
    sameList(target.selected_paths, ["/id", "/active", "/items/sku", "/items/qty", "/items/price", "/items/note"])
}

function nativeTreeMatches(tree: Evidence, document: Evidence, rootFields: Record<string, string>, itemFields: Record<string, string>) {
  const schema: Evidence[] = tree.schema, instances: Evidence[] = tree.instances
  if (!Array.isArray(schema) || !Array.isArray(instances) || tree.node_count !== instances.length ||
    schema.length !== 2 + Object.keys(rootFields).length + Object.keys(itemFields).length) return false
  const arrayIndex = Object.keys(rootFields).length + 1
  const definitions: [string, string, number | null, boolean][] = [
    ["", "object", null, false],
    ...Object.entries(rootFields).map(([field, type]): [string, string, number, boolean] => [`/${field}`, type, 0, false]),
    ["/items", "object", 0, true],
    ...Object.entries(itemFields).map(([field, type]): [string, string, number, boolean] => [`/items/${field}`, type, arrayIndex, false]),
  ]
  if (definitions.some(([path, type, parent, array], i) => {
    const node = schema[i]
    return !node || node.index !== i || node.path !== path || node.type !== type || node.parent !== parent ||
      node.is_array !== array || node.is_container !== (type === "object") ||
      !sameList(node.children, definitions.flatMap((definition, index) => definition[2] === i ? [index] : []))
  })) return false
  const expected: { path: string; type: string; schema: number; parent: number | null; value?: unknown }[] = [
    { path: "", type: "object", schema: 0, parent: null },
    ...Object.entries(rootFields).map(([name, type], index) => ({
      path: `/${name}`, type, schema: index + 1, parent: 0, value: document[name],
    })),
    { path: "/items", type: "array", schema: arrayIndex, parent: 0 },
  ]
  for (const [i, item] of document.items.entries()) {
    const path = `/items/${i}`, parent = expected.length
    expected.push({ path, type: "object", schema: arrayIndex, parent: arrayIndex })
    for (const [j, [name, type]] of Object.entries(itemFields).entries())
      expected.push({ path: `${path}/${name}`, type, schema: j + arrayIndex + 1, parent, value: item[name] ?? null })
  }
  return instances.length === expected.length && expected.every((item, i) => {
    const node = instances[i]
    if (!node || node.index !== i || node.parent !== item.parent || node.path !== item.path ||
      node.type !== item.type || node.schema_index !== item.schema) return false
    if (item.type === "object" || item.type === "array")
      return sameList(node.children, expected.flatMap((child, j) => child.parent === i ? [j] : []))
    if (item.value === null) return node.is_null === true && node.value === null
    if (node.is_null !== false) return false
    if (item.type === "integer") return (Number.isSafeInteger(node.value) || typeof node.value === "string" && /^-?\d+$/.test(node.value)) &&
      String(node.value) === String(item.value)
    if (item.type === "real") return (typeof node.value === "number" || typeof node.value === "string" && node.precision === "exact_native") &&
      Number(node.value) === Number(item.value)
    return node.value === item.value
  })
}

function variableReceipt(evidence: ExecutionEvidence, run: Execution, node: NodeXml, fields: NativeNodeCase["fields"],
  oracle: string, labels?: string[]) {
  const guid = nativePort(node, "output", "variables")
  if (!guid) return
  const names = Object.keys(fields)
  return boundReads(evidence, run).find(({ request, receipt }) => {
    try {
      const execution = receipt.output.execution.execution_id, output = receipt.output.output
      if (!request.input.read?.variable_ports?.includes(0) || output?.status !== "complete" || output.execution_id !== execution) return false
      const ports: Evidence[] = output.variable_ports?.filter((p: Evidence) => p.port === 0) ?? []
      const port = ports[0], definitions: Evidence[] = port?.variables
      if (ports.length !== 1 || port?.port_guid !== guid || port.kind !== "variables" || port.source !== "execution" ||
        port.execution_id !== execution || port.fresh !== true || port.complete !== true || port.count !== names.length ||
        port.completeness?.loaded !== true || port.completeness.count !== names.length ||
        port.completeness.store_count !== names.length || port.completeness.unique_ids !== names.length ||
        !Array.isArray(definitions) || definitions.length !== names.length ||
        definitions.some((v, i) => (typeof v.id !== "number" && (typeof v.id !== "string" || !v.id.trim())) ||
          v.index !== i || v.name !== names[i] || v.type !== fields[v.name] || typeof v.label !== "string" ||
          labels !== undefined && v.label !== labels[i]) || new Set(definitions.map(v => v.id)).size !== names.length) return false
      const values = definitions.map(v => nativeCell(v.cell, v.type, v.type))
      return compareCsv(oracle, csvText([names, values]), 0, { columns: fields, ordered: true, delimiter: "," }).passed
    } catch {
      return false
    }
  })
}

async function fixtureRows(taskDir: string, name: string) {
  const parsed = parseCsv(await Bun.file(path.join(taskDir, "inputs", name)).text(), ",")
  if ("error" in parsed) throw Error(`Invalid fixture ${name}`)
  return parsed.rows.slice(1)
}

type VariableExpression = { name: string; type: string; formula?: string; intermediate?: boolean }
function variableExpressions(node: NodeXml, run: Execution, expected: VariableExpression[]) {
  const saved = engineItems(node, "Expressions"), rb = readback(run), actual: Evidence[] = rb.expressions
  return rb.kind === "variables_calculator" && rb.syntax_validation === "accepted_by_loginom_next" &&
    Array.isArray(actual) && actual.length === expected.length && saved.length === expected.length &&
    expected.every(({ name, type, formula, intermediate }, i) => {
      const field = actual[i], xml = saved[i]
      return field?.index === i && field.name === name && field.label === name && field.type === type &&
        field.intermediate === !!intermediate && typeof field.formula === "string" && !!field.formula.trim() &&
        (formula === undefined || formulaMatches(field.formula, formula)) &&
        xml?.Name === name && xml.DataType === xmlTypes[type] && (xml.DisplayName ?? xml.Name) === name &&
        (xml.Intermediate === "true" || xml.IsIntermediate === "true") === !!intermediate &&
        formulaMatches(xml.Expression, field.formula)
    })
}

function formulaMatches(actual: unknown, expected: string) {
  const tokens = (formula: string) => formula.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s]/gu) ?? []
  return typeof actual === "string" && sameList(tokens(actual), tokens(expected))
}

async function verifyVariables(ctx: NativeContext) {
  const { id, taskDir, stages, runs, evidence, spec, oracle } = ctx
  const role = stages.target ? "target" : "source"
  const producer = stages[role]!, run = runs[role]!, rb = readback(run)
  const columns = stages.columns!, conversion = readback(runs.columns)
  const input = conversion.variable_input
  const labels = id === "variables-calculator-expr" || id === "variables-replace-subset" ? Object.keys(spec.fields)
    : id === "variables-colunion-multi" ? ["a0", "title", "empty", "a0", "title", "ratio", "a1", "zero", "flag", "missing"] : undefined
  const read = variableReceipt(evidence, run, producer, spec.fields, oracle, labels)
  if (columns.engine.ResultTableKind !== "vdtrColumns" || conversion.kind !== "variables_to_table" ||
    input?.kind !== "variables" || input.input !== 0 || input.output !== 0 ||
    input.source_port_guid !== nativePort(producer, "output", "variables") ||
    input.target_port_guid !== nativePort(columns, "input", "variables") ||
    !sameNode(input.source, run.receipt.output.node) || !read || !after(runs.columns!.request, read.receipt)) return false
  if (id === "variables-calculator-expr") {
    const [[units, rate, label] = []] = await fixtureRows(taskDir, "calculator-values.csv")
    return variableExpressions(producer, run, [
      { name: "base", type: "integer", formula: `2 * ${units} + 3`, intermediate: true },
      { name: "remainder", type: "integer", formula: "Expr.base - 19" },
      { name: "amount", type: "real", formula: `Expr.base * ${rate}` },
      { name: "title", type: "string", formula: `${JSON.stringify(label)} + " итог"` },
      { name: "below_limit", type: "boolean", formula: "Expr.base < 20" },
    ])
  }
  if (id === "variables-from-table-row") {
    return rb.kind === "variables_from_table" && rb.port_kind === "variables" && rb.output_port === 0 &&
      isDeepStrictEqual(rb.fields?.map((field: Evidence) => [field.name, field.type, field.aggregations]),
        Object.entries(spec.fields).map(([name, type]) => [name, type, ["first"]]))
  }
  if (id === "variables-replace-subset") {
    const [valuesFile, rulesFile] = await Promise.all([
      fixtureRows(taskDir, "replace-values.csv"), fixtureRows(taskDir, "replace-rules.csv"),
    ])
    if (!verifyVariableLiterals(ctx, "source", valuesFile)) return false
    const rules: Evidence[] = rb.rules
    return rb.kind === "variables_replace" && rules?.length === 2 &&
      ["Status", "Count"].every(name => {
        const rule = rules.find(r => r.variable?.name === name)
        const cast = (value: string | undefined) => name === "Count" ? Number(value) : value
        return rule?.variable.kind === "input_variable" && rule.type === spec.fields[name] && rule.other === "keep" &&
          (name === "Count" ? rule.precision === undefined || rule.precision === 0 : rule.case_sensitive === true) &&
          !(rule.regex_pairs?.length) &&
          isDeepStrictEqual(rule.pairs?.map((pair: Evidence) => [pair.from, pair.to]),
            rulesFile.filter(([field]) => field === name).map(([, from, to]) => [cast(from), cast(to)]))
      })
  }
  if (rb.kind !== "variables_column_union" || rb.mapping !== "automatic" || rb.input_count !== 3 ||
    !variableUnionLinks(rb, stages, runs, ["source", "second", "third"])) return false
  for (const role of ["source", "second", "third"]) {
    if (!verifyVariableLiterals(ctx, role, await fixtureRows(taskDir, spec.stages[role]!.fixtureFile!))) return false
  }
  const names = Object.keys(spec.fields).slice(0, 6)
  const expected = parseCsv(oracle, ",")
  if ("error" in expected) return false
  const firstFields = Object.fromEntries(names.map(name => [name, spec.fields[name]!]))
  const firstOracle = csvText(expected.rows.map(row => row.slice(0, names.length)))
  const previous = matchingExecutions(evidence.nodes, producer.id).map(item => item.pair).find(first => {
    const rb = readback(first)
    return after(run.request, first.receipt) && sameNode(first.receipt.output.node, run.receipt.output.node) &&
      first.request.input.target.type === "variables.column_union" && first.request.input.mode === "append_variables" &&
      rb.kind === "variables_column_union" && rb.mapping === "automatic" && rb.input_count === 2 &&
      variableUnionLinks(rb, stages, runs, ["source", "second"]) &&
      boundReads(evidence, first).some(read => after(run.request, read.receipt)) &&
      !!variableReceipt(evidence, first, producer, firstFields, firstOracle, ["a0", "title", "empty", "a0", "title", "ratio"])
  })
  return !!previous
}

function verifyVariableLiterals(ctx: NativeContext, role: string, rows: string[][]) {
  const node = ctx.stages[role]!, run = ctx.runs[role]!
  const fields = Object.fromEntries(rows.map(([name, type]) => [name, type]))
  return variableExpressions(node, run, rows.map(([name, type]) => ({ name: name!, type: type! }))) &&
    !!variableReceipt(ctx.evidence, run, node, fields,
      csvText([Object.keys(fields), rows.map(row => row[2]!)]), Object.keys(fields))
}

function variableUnionLinks(rb: Evidence, stages: Stages, runs: Record<string, Execution>, roles: string[]) {
  return rb.inputs?.length === roles.length && roles.every((role, i) => {
    const input = rb.inputs[i]
    return input?.kind === "variables" && input.input === i && input.output === 0 &&
      input.source_port_guid === nativePort(stages[role]!, "output", "variables") &&
      input.target_port_guid === nativePort(stages.target!, "input", "variables", i) &&
      sameNode(input.source, runs[role]?.receipt.output.node)
  })
}

function createdFile(run: Execution, destination: string, bytes: Uint8Array) {
  const result = run.receipt.output, output = result.output, execution = result.execution.execution_id
  const files = output?.file_artifacts, file = files?.[0]
  return output?.status === "complete" && output.execution_id === execution && Array.isArray(files) && files.length === 1 &&
    file?.destination === destination && file.execution_id === execution && file.bytes === bytes.length && bytes.length > 0 &&
    file.freshness_basis === "native_absence_check_and_completed_execution" &&
    file.sha256 === new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
}

async function verifyLgd(ctx: NativeContext) {
  const { stages, runs, packagePath, artifactDir } = ctx
  const destination = stages.nativeExport!.engine.FileName, source = stages.target!
  const exporter = runs.nativeExport!, importer = runs.target!, exported = readback(exporter), imported = readback(importer)
  if (!attemptFile(destination, packagePath, ".roundtrip.lgd") || source.engine.FileName !== destination ||
    source.engine.UseChecksum !== "true" || !after(importer.request, exporter.receipt) ||
    exported.kind !== "lgd_export" || exported.destination !== destination || exported.settings?.compression !== 2 ||
    exported.settings.checksum !== 1 || imported.kind !== "lgd_import" || imported.source?.source_path !== destination ||
    imported.source.checksum !== true || imported.source.compression !== "LZ4" || imported.source.written_checksum !== "Сжатых данных" ||
    imported.source.connection !== "Локальное" || imported.source.source_variable) return false
  const saved = Bun.file(path.join(artifactDir, "results", path.posix.basename(destination)))
  if (!await saved.exists() || !createdFile(exporter, destination, await saved.bytes())) return false
  // A later upload could replace the exported bytes before the import.
  return !ctx.evidence.deliveries.some(({ receipt }) => after(receipt, exporter.receipt) &&
    (receipt.output.outcome ?? receipt.output.output)?.destination === destination)
}

async function verifyWorkbook(ctx: NativeContext) {
  const { stages, runs, mainRead, packagePath, artifactDir, taskDir } = ctx
  const sort = readback(runs.target)
  if (sort.kind !== "sorting" || sort.comparison?.mode !== "binary" || sort.keys?.length !== 1 ||
    sort.keys[0].name !== "Code" || sort.keys[0].direction !== "ASC" || sort.keys[0].type !== "string" ||
    sort.keys[0].case_sensitive !== true || !oneEngineItem(stages.target!, "SortingColumns",
      item => item.Name === "Code" && (item.SortDirection ?? "sdAsc") === "sdAsc")) return false
  const destination = stages.workbook!.engine.FileName, exported = readback(runs.workbook)
  if (!attemptFile(destination, packagePath, ".numeric.xlsx") || exported.kind !== "excel_export" ||
    exported.destination !== destination || exported.settings?.destination !== destination ||
    exported.settings.sheet_name !== "Данные" || exported.settings.file_type !== 1 || exported.settings.header !== 1 ||
    exported.settings.number_format !== 1 || exported.settings.decimal_count !== 2 || exported.settings.divide_thousands !== true ||
    Object.keys(exported.bindings ?? {}).length ||
    !after(runs.workbook!.request, mainRead.receipt)) return false
  const file = Bun.file(path.join(artifactDir, "results", path.posix.basename(destination)))
  if (!await file.exists() || file.size > 2 * 1024 * 1024 || !createdFile(runs.workbook!, destination, await file.bytes())) return false
  const python = Bun.spawn(["python3", "-B", path.join(taskDir, "oracle.py"), file.name!],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
  const [output, status] = await Promise.all([new Response(python.stdout).text(), python.exited])
  return status === 0 && output === ctx.oracle
}

async function verifySqlite(ctx: NativeContext) {
  const { stages, runs, taskDir, evidence } = ctx
  const run = runs.target!, node = stages.target!, connection = stages.connection!, rb = readback(run)
  const filename = rb.database_path
  if (rb.kind !== "database_import" || rb.mode !== "sql" || rb.connection?.reference_node_id !== connection.id ||
    rb.connection?.database_path !== filename || !remoteFile(filename) || !matchesInputFile(filename, "people.db")) return false
  const query = (sql: unknown) => typeof sql === "string" ? sql.trim().replace(/;$/, "").replace(/["\x60]/g, "")
    .replace(/\s+/g, " ").replace(/\s*,\s*/g, ",").replace(/\s*=\s*/g, "=").toLowerCase() : undefined
  const canonical = query(rb.sql)
  const allowed = ["select amount,id,label from people where active=1 or active is null order by id desc",
    "select amount,id,label from people where active is null or active=1 order by id desc"]
  const saved = node.engine.SQL ?? node.engine.SQLText ?? node.engine_children?.find(child => ["SQL", "SQLText"].includes(child.tag))?.text
  return !!canonical && allowed.includes(canonical) && query(saved) === canonical &&
    verifiedDelivery(evidence.deliveries, run, filename, await Bun.file(path.join(taskDir, "inputs/people.db")).bytes())
}

function configuredMode(evidence: ExecutionEvidence, node: NodeXml, before: NodeCall, mode: number, afterRead?: NodeCall) {
  return evidence.nodes.findLast(({ request, receipt }) => {
    const rb = receipt.output.configuration?.readback, values: Evidence[] = rb?.variables ?? []
    return request.tool.endsWith("node_apply") && request.input.target?.type === "variables.user" &&
      request.input.target.kind === "existing" && request.input.finish === "done" && request.input.mode === "values" &&
      request.input.target.ref?.node_id === node.id && sameNode(receipt.output.node, request.input.target.ref) &&
      sameNode(receipt.output.node, rb?.node) && rb?.kind === "user_variables" && rb.values_are === "independent_owned_user_variables" &&
      receipt.output.configuration.status === "applied" && values.some(field =>
        field.name === "Mode" && field.type === "integer" && field.cell?.is_null === false && String(field.cell.value) === String(mode)) &&
      sameList(rb.changed, ["Mode"]) && !(rb.removed?.length) &&
      after(before, receipt) && (!afterRead || after(request, afterRead))
  })
}

async function verifyCondition(ctx: NativeContext) {
  const { stages, runs, evidence, mainRead, spec, oracle } = ctx
  const target = stages.target!, variables = stages.variables!, current = runs.target!, rb = readback(current)
  const signature = (rb: Evidence) => rb.kind === "control_condition" && rb.mode === "variable_branch" &&
    rb.pass_to_output === true && rb.debug_mode === false && rb.branches?.length === 2 &&
    rb.branches[0].name === "Detailed" && rb.branches[0].output_port === 0 &&
    rb.branches[0].conditions?.length === 1 && rb.branches[0].conditions[0].variable === "Mode" &&
    rb.branches[0].conditions[0].relation === "=" && rb.branches[0].conditions[0].value === 1 &&
    rb.branches[1].name === "Иначе" && rb.branches[1].output_port === 1 && rb.branches[1].conditions === null
  const activity = (read: Execution, active: number) => isDeepStrictEqual(
    read.receipt.output.output?.branch_activity?.map((row: Evidence) => [row.port, row.executed]), [[0, active === 0], [1, active === 1]])
  if (!signature(rb) || !activity(mainRead, 1) || current.request.input.target.kind !== "existing" ||
    Object.keys(current.request.input.parameters ?? {}).length || current.request.input.inputs?.length ||
    current.request.input.variable_inputs?.length) return false
  const owner = current.receipt.output.node
  const first = matchingExecutions(evidence.nodes, target.id).map(item => item.pair).find(run =>
    run.request.input.target.type === "control.condition" && run.request.input.mode === "variable_branch" &&
    sameNode(run.receipt.output.node, owner) && after(current.request, run.receipt) &&
    run.receipt.output.execution.execution_id !== current.receipt.output.execution.execution_id &&
    signature(readback(run)))
  if (!first || !linkedExecution(runs.source!, first)) return false
  if (!savedMode(variables, 0)) return false
  const firstRead = tableReceipt(evidence, first, target, spec.fields, oracle)
  const detailed = runs.detailed!
  if (!firstRead || !activity(firstRead, 0) || !after(detailed.request, firstRead.receipt)) return false
  const one = configuredMode(evidence, variables, first.request, 1)
  const zero = configuredMode(evidence, variables, current.request, 0, detailed.receipt)
  if (!one || !zero || !sameNode(one.receipt.output.node, zero.receipt.output.node) ||
    !sameNode(zero.receipt.output.node, { ...owner, node_id: variables.id }) ||
    !linkedExecution(one, first, "variables", 4)) return false
  return nativeTextExport(ctx, "detailed", first, firstRead, 0, ".detailed.csv")
}

function xmlDescendants(settings: readonly XmlSetting[]): XmlSetting[] {
  return settings.flatMap(node => [node, ...xmlDescendants(node.children)])
}

function savedMode(node: NodeXml, value: number) {
  const definitions = xmlDescendants((node.port_settings ?? []).filter(port => port.direction === "output" &&
    port.attributes.Name === "UserVariables")).filter(item => item.tag === "Item" && item.attributes.Name === "Mode")
  const definition = definitions[0]
  const defaultValue = definition?.children.find(item => item.tag === "DefaultValue")?.attributes.Value ??
    definition?.attributes.Value
  return definitions.length === 1 && definition?.attributes.DataType === "dtInteger" &&
    typeof defaultValue === "string" && defaultValue === String(value)
}

async function validateWarehouseArtifact(taskDir: string, attemptDir: string) {
  const acceptance = await Bun.file(path.join(taskDir, "acceptance.json")).json()
  if (!isDeepStrictEqual(acceptance, { required_type_fragments: ["component.imports.Warehouse"], linked_nodes: false }))
    throw Error("acceptance.json differs from offline Warehouse case")

  const results = path.join(attemptDir, "artifact/results")
  const fixture = await Bun.file(path.join(taskDir, "inputs/warehouse.json")).json()
  const requestFile = Bun.file(path.join(results, "warehouse-request.json"))
  // @ts-expect-error The runtime ships this parameter validator as untyped ESM.
  const { validateWarehouseImportParameters } = await import("../../packages/loginom-runtime/client/lib/imports-warehouse-parameters.mjs")
  const failures: string[] = []
  try {
    const request = await requestFile.json()
    validateWarehouseImportParameters(request.parameters, request.mode, request)
    const expected = {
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
    if (!isDeepStrictEqual(request, expected)) failures.push("Warehouse: offline request differs from the fixture contract")
  } catch {
    failures.push("Warehouse: valid warehouse-request.json required")
  }
  const csv = Bun.file(path.join(results, warehouseNodeCase + ".result.csv"))
  if (!await csv.exists() || !isDeepStrictEqual(await csv.bytes(), await Bun.file(path.join(taskDir, "oracle.csv")).bytes()))
    failures.push("Warehouse: result bytes differ from oracle.csv")
  return { errors: [], failures }
}

function sortingKeys(rb: Evidence, keys: string[][]) {
  return rb.kind === "sorting" &&
    isDeepStrictEqual(rb.keys?.map((field: Evidence) => [field.name, field.direction]), keys)
}

function outputSources(rb: Evidence, sources: string[][]) {
  return isDeepStrictEqual(rb.output_mapping?.fields?.filter((field: Evidence) => !field.excluded)
    .map((field: Evidence) => [field.name, field.source_name]), sources)
}

function calculatorField(rb: Evidence, name: string, type: string, formula: string) {
  const fields = rb.expressions
  return rb.kind === "calculator" && fields?.length === 1 &&
    fields[0]?.name === name && fields[0].type === type && fields[0].intermediate === false &&
    fields[0].replace === false && formulaMatches(fields[0].formula, formula)
}

function dateTimeParts(rb: Evidence) {
  const enabled = rb.fields?.map((field: Evidence) => [field.name, field.matrix.flatMap((row: Evidence) =>
    ["first", "last", "number", "string"].filter(flag => row[flag] === true)
      .map(flag => [row.func, row.iso, flag]))])
  return isDeepStrictEqual(enabled, [
    ["StartAt", [[4, false, "number"], [6, false, "number"], [10, false, "number"], [12, false, "number"], [16, false, "first"]]],
    ["EndAt", [[16, false, "first"]]],
  ])
}

async function verifyReplacement(ctx: NativeContext, rb: Evidence) {
  const expected = (await fixtureRows(ctx.taskDir, "replacement-rules.csv"))
    .map(([from, to]) => ({
      from: { type: "string", value: from === "?" ? null : from },
      to: { type: "string", value: to === "?" ? null : to },
    }))
  const [rule, ...extra] = rb.rules ?? []
  return rb.kind === "replacement" && rb.mode === "exact" && rb.output_mode === "replace" && !extra.length &&
    isDeepStrictEqual(rule?.field, { kind: "input_field", name: "Code" }) && rule.type === "string" &&
    rule.case_sensitive === true && isDeepStrictEqual(rule.other, { mode: "keep" }) &&
    isDeepStrictEqual(rule.pairs, expected)
}

function typedTextExport(node: NodeXml, rb: Evidence, fields: NativeNodeCase["fields"],
  format: NonNullable<NativeNodeCase["exportFormat"]>) {
  const settings = rb.settings
  const mapping = rb.input_mapping
  return rb.format === "delimited" && settings?.encoding === 65001 && settings.delimiter === format.delimiter &&
    settings.header === 1 && settings.bom === false && settings.text_qualifier === '"' &&
    settings.decimal_separator === "." && settings.null_marker === format.nullMarker &&
    (node.engine.WriteBOM ?? "false") === "false" && (node.engine.TextQualifier ?? '"') === '"' &&
    (!format.lf || settings.line_ending === 0 && [undefined, "0", "leLF", "leUnix", "LF"].includes(node.engine.LineEnding)) &&
    mapping?.port === 0 && isDeepStrictEqual(mapping.fields?.map((field: Evidence) => [field.name, field.type, field.source_name]),
      Object.entries(fields).map(([name, type]) => [name, type, name])) &&
    persistedExportSchema(node, fields)
}

function persistedExportSchema(node: NodeXml, fields: NativeNodeCase["fields"]) {
  const guid = nativePort(node, "input")
  const schema = node.input_schemas?.find(socket => socket.socket.Guid === guid || socket.socket.Name === "DataSource")
  return !schema?.columns.length || isDeepStrictEqual(schema.columns.map(field => [field.Name, field.DataType]),
    Object.entries(fields).map(([name, type]) => [name, xmlTypes[type]]))
}

const cliEventParts = new Map([
  ["tool_use", "tool"], ["step_start", "step-start"], ["step_finish", "step-finish"],
  ["text", "text"], ["reasoning", "reasoning"],
])

function restSimulationInterval(raw: string, sessionId: string, run: Execution) {
  const operationId = run.request.input.operation_id
  let minEventMs = Infinity, maxEventMs = -Infinity
  try {
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      const event: unknown = JSON.parse(line)
      if (!record(event) || typeof event.sessionID !== "string" || !event.sessionID) return
      if (event.sessionID !== sessionId) continue
      if (!finiteTimestamp(event.timestamp) || typeof event.type !== "string") return
      minEventMs = Math.min(minEventMs, event.timestamp)
      maxEventMs = Math.max(maxEventMs, event.timestamp)
      const part = event.part
      if (event.type === "error" || event.type === "session.status") {
        if (part !== undefined) return
        continue
      }
      const partType = cliEventParts.get(event.type)
      if (!partType || !record(part) || part.type !== partType ||
        (part.sessionID !== undefined && part.sessionID !== sessionId)) return
      const state = part.state
      if (partType === "tool" && (typeof part.tool !== "string" || !record(state) || !restToolAllowed(part.tool, state, operationId)))
        return
      const time = partType === "tool" && record(state) ? state.time : part.time
      if (partType !== "tool" && time === undefined) continue
      // The CLI emits terminal tool events after the call has already started.
      if (!record(time) || !finiteTimestamp(time.start) || !finiteTimestamp(time.end) || time.end < time.start) return
      minEventMs = Math.min(minEventMs, time.start)
      maxEventMs = Math.max(maxEventMs, time.end)
    }
    if (Number.isFinite(minEventMs) && Number.isFinite(maxEventMs)) return { minEventMs, maxEventMs }
  } catch {
    return
  }
}

function finiteTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function restToolAllowed(tool: string, state: Record<string, unknown>, operationId: string) {
  const input = state.input
  if (!tool || !record(input) || (state.status !== "completed" && state.status !== "error")) return false
  if (/(?:^|_)(?:bash|shell|exec_command|webfetch|websearch|http_request|browser_run_code|test_connection)(?:_|$)/.test(tool))
    return false
  const parameters = record(input.parameters) ? input.parameters : undefined
  if (/(?:^|_)dock_connection_/.test(tool) && (connectionProbe(input) || connectionProbe(parameters))) return false
  if (tool === "loginom_dock_node_apply" && record(input.target) && input.target.type === "integration.rest_request" &&
    input.operation_id !== operationId) return false
  if (/^(?:loginom_)?dock_action_run$/.test(tool)) {
    if (networkAction(input.action_key, (parameters ?? input).active) ||
      connectionProbe(input) || connectionProbe(parameters)) return false
    if ((restRequest(input) || restRequest(parameters)) &&
      !matchesRestOperation(input.operation_id, parameters?.operation_id, operationId)) return false
  }
  if (/^(?:loginom_)?dock_operation_inspect$/.test(tool) && state.status === "completed") {
    if (record(state.metadata) && state.metadata.truncated === true) return false
    return restInspectionOnly(state.output, operationId)
  }
  return true
}

function matchesRestOperation(outerId: unknown, innerId: unknown, operationId: string) {
  return (outerId ?? innerId) === operationId && (innerId === undefined || innerId === operationId)
}

const connectionTest = /(?:^|[._-])(?:test|connect|verify|probe)(?:[._-]|$)/i
const connectionActivation = /(?:^|[._-])(batch_)?set_active$/i

function connectionProbe(input: unknown, inspection?: { parameters: Record<string, unknown> | undefined }) {
  if (!record(input)) return false
  if (input.verify === true) return true
  const action = input.action ?? inspection?.parameters?.action
  if (typeof action !== "string") return false
  const name = action.trim()
  if (connectionTest.test(name)) return true
  const activation = connectionActivation.exec(name)
  if (!activation) return false
  if (!inspection) return input.active !== false
  if (input.status === "error") return true
  if (!activation[1]) return (input.action === undefined ? inspection.parameters?.active : input.active) !== false

  // Dock reports batch activation per connection. Request parameters can fill in for absent results.
  const results = input.results
  if (results === undefined) return inspection.parameters?.active !== false
  return !Array.isArray(results) || results.length === 0 ||
    results.some(row => !record(row) || row.active !== false || row.status === "error")
}

function networkAction(key: unknown, active: unknown) {
  if (typeof key !== "string") return false
  const action = key.trim().toLowerCase()
  const words = action.split(/[._-]/)
  return (words.includes("connection") && (connectionTest.test(action) || words.includes("check") ||
    (connectionActivation.test(action) && active !== false))) ||
    /^(?:network|external)[._](?:probe|request)$|^http[._]request$/.test(action)
}

function restRequest(input: unknown) {
  if (!record(input)) return false
  const type = "integration.rest_request"
  return [input.action_key, input.type, input.node_type].includes(type) ||
    [input.target, input.node].some(node => record(node) && node.type === type) ||
    (record(input.configuration) && record(input.configuration.readback) && input.configuration.readback.kind === "rest_request")
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function restInspectionOnly(value: unknown, operationId: string) {
  try {
    // The CLI joins Dock's JSON receipt and separate verification text blocks.
    const receipt: unknown = typeof value === "string" ? JSON.parse(value.split(/\r?\n\r?\n/, 1)[0]!) : value
    if (!record(receipt) || (receipt.output !== undefined && !record(receipt.output))) return false
    const retained = receipt.output?.outcome
    if (retained == null) return true
    const outcome: unknown = typeof retained === "string" ? JSON.parse(retained) : retained
    if (!record(outcome)) return false
    const output = record(outcome.output) ? outcome.output : undefined
    const parameters = record(outcome.parameters) ? outcome.parameters : undefined
    if (networkAction(outcome.action_key, (parameters ?? output ?? outcome).active) ||
      connectionProbe(outcome) || connectionProbe(parameters) || connectionProbe(output ?? {}, { parameters })) return false
    if (!restRequest(outcome) && !restRequest(output)) return true
    return matchesRestOperation(outcome.operation_id, output?.operation_id, operationId)
  } catch {
    return false
  }
}

async function restNetworkDenied(attemptDir: string, sessionId: string, run: Execution,
  interval: { minEventMs: number; maxEventMs: number }) {
  try {
    // The operator's isolation receipt lives beside result.json, outside model artifacts.
    const receipt = await Bun.file(path.join(attemptDir, "network-policy.json")).json()
    return receipt.external_egress === "denied" && receipt.connection_probe_disabled === true &&
      receipt.session_id === sessionId && receipt.operation_id === run.request.input.operation_id &&
      receipt.execution_id === run.receipt.output.execution.execution_id &&
      Number.isFinite(receipt.active_from_ms) && receipt.active_from_ms <= Math.min(run.request.start, interval.minEventMs) &&
      Number.isFinite(receipt.active_through_ms) && receipt.active_through_ms >= Math.max(run.receipt.end, interval.maxEventMs)
  } catch {
    return false
  }
}

async function verifyLocalRest(ctx: NativeContext) {
  const target = ctx.stages.target!, run = ctx.runs.target!, rb = readback(run), request = run.request.input
  const parameters = request.parameters, file = rb.simulation?.file_path
  const url = "https://offline.example.invalid/parcels"
  if (!remoteFile(file) || !matchesInputFile(file, "response.json") ||
    rb.kind !== "rest_request" || rb.method !== "GET" || rb.body_field != null || parameters?.body_field != null ||
    !sameList(request.inputs, []) || !sameList(parameters?.query_parameters, []) || !sameList(rb.query_parameters, []) ||
    !sameList(rb.connection?.query_parameters, []) || rb.connection.name !== "Offline parcels" ||
    rb.connection.base_url !== url || rb.connection.method !== "GET" || rb.connection.authentication !== "none" ||
    rb.connection.reference_node_id !== ctx.stages.connection?.id ||
    parameters?.connection?.name !== rb.connection.name || parameters?.connection?.base_url !== url ||
    (parameters?.connection?.method ?? "GET") !== "GET" ||
    !isDeepStrictEqual(parameters?.simulation, { enabled: true, file_path: file }) || rb.simulation.enabled !== true ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target.vendor_guid ?? "")) return false
  const settingOwners = [target.engine, target.component, ...(target.engine_children ?? [])
    .filter(child => child.tag === "AdditionalParams").map(child => child.attributes)]
  if (!settingOwners.some(settings => settings?.UseResponseStub === "true" && settings.ResponseStub === file)) return false
  const bytes = await Bun.file(path.join(ctx.taskDir, "inputs/response.json")).bytes()
  return verifiedDelivery(ctx.evidence.deliveries, run, file, bytes)
}

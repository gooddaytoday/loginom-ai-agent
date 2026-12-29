import path from "node:path"
import { evalsRoot } from "./config"
import { nodeCase, type NodeStage, type StageLink } from "./node-cases"
import { crossTableBindings } from "./node-bindings"

export const xsiType = "{http://www.w3.org/2001/XMLSchema-instance}type"
export type XmlSetting = { tag: string; attributes: Record<string, string>; children: XmlSetting[]; text?: string }
type XmlSchema = { socket: Record<string, string>; columns: Record<string, string>[] }
type XmlPort = {
  direction: "input" | "output" | "service_input" | "service_output"
  attributes: Record<string, string>
}

export type NodeXml = { scope: string; id: string; type: string; engine: Record<string, string>;
  engine_children?: XmlSetting[];
  input_column_extensions?: (XmlSetting & { field: string | null })[];
  attributes?: Record<string, string>;
  ports?: XmlPort[];
  port_settings?: (XmlSetting & { direction: "input" | "output" })[];
  input_schemas?: XmlSchema[];
  output_schemas?: XmlSchema[];
  component_settings?: XmlSetting[];
  component?: Record<string, string>;
  vendor_guid?: string;
  referenced_vendor_guid?: string;
  base_node_guid?: string;
  special_ports?: XmlPort[];
  columns: { Name?: string; InputColumnInfoName?: string; DataType?: string; DataKind?: string; UsageType?: string; extension: Record<string, string> }[];
  output_columns?: { Name?: string; DataType?: string; source: string | null }[];
  output_autosync?: boolean;
  inputs: Record<string, string>; outputs: Record<string, string>;
  control_ports?: Record<string, string>[]; control_sockets?: Record<string, string>[]; property_bindings?: Record<string, string>[];
  variables: { Name?: string; DataType?: string; OriginType?: string; default_value?: Record<string, string> }[] }
export type NodeXmlLink = { scope: string; source: Record<string, string>; target: Record<string, string> }

type ServiceNode = Omit<NodeXml, "id" | "type"> & { id: string | null; type: string | null }

export type PackageXml = {
  nodes: NodeXml[]
  links: NodeXmlLink[]
  service_nodes?: ServiceNode[]
  service_links?: NodeXmlLink[]
  // Regular nodes and links of a ModelUnit are in the flat arrays under its scope.
  model_units?: {
    scope: string
    parent_scope: string
    owner_node_id: string | null
    service_nodes: ServiceNode[]
    service_links: NodeXmlLink[]
  }[]
}

export const numericType = (type: string | undefined) => type !== undefined && ["dtFloat", "dtInteger"].includes(type)

export async function readNodeXml(artifactDir: string, settings = false): Promise<PackageXml | { invalid: string }> {
  const child = Bun.spawn(["python3", path.join(evalsRoot, "script/inspect-node-package.py"),
    path.join(artifactDir, "package.lgp"), path.join(artifactDir, "unpacked"),
    ...(settings ? ["--settings"] : [])], { stdout: "pipe", stderr: "pipe" })
  const [output, error, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (exit !== 0) throw Error(`XML inspector failed: ${error}`)
  return JSON.parse(output)
}

export function checkNodeXml(xml: PackageXml, id: string, required: Set<string>) {
  const contract = nodeCase(id)
  const failures: string[] = []
  const imports = xml.nodes.filter(n => n.type === "TBGImportTextFile")
  const crosses = xml.nodes.filter(n => n.type === "TBGCrossTabEngine")
  const exports = xml.nodes.filter(n => n.type === "TBGExportTextFile")
  const cross = crosses[0]
  if (required.has("crosstable")) {
    if (crosses.length !== 1) failures.push("crosstable: exactly one native CrossTable required")
    if (cross && contract.coverage) {
      const types: Record<string, string> = { string: "dtString", real: "dtFloat", integer: "dtInteger" }
      const functions: Record<string, string> = { sum: "ctatSum", count: "ctatCount", unique_count: "ctatUniqueCount", null_count: "ctatNullCount", max: "ctatMax" }
      const expected = [
        ...contract.keys.map((name, order) => ({ name, type: "string", role: "utActive", order, functions: [] as string[] })),
        ...contract.dimensions.map((name, order) => ({ name, type: "string", role: "utGroup", order, functions: [] as string[] })),
        ...contract.facts.map((fact, order) => ({ ...fact, role: "utValue", order })),
      ]
      if (cross.columns.length !== expected.length || expected.some(field => {
        const columns = cross.columns.filter(c => c.Name === field.name), c = columns[0]
        return columns.length !== 1 || !c || c.InputColumnInfoName !== field.name || c.DataType !== types[field.type] ||
          c.DataKind !== (field.type === "string" ? "dkDiscrete" : "dkContinuous") || c.UsageType !== field.role ||
          Number(c.extension.Order ?? 0) !== field.order ||
          field.role === "utValue" && JSON.stringify((c.extension.AggregationTypes ?? "").split(/\s+/).filter(Boolean).sort()) !== JSON.stringify(field.functions.map(f => functions[f]).sort()) ||
          c.extension.NullGroup === "true" || c.extension.OtherGroup === "true" || Number(c.extension.SlidingUniqueValuesMinCount ?? 0) !== 0
      })) failures.push("crosstable: exact typed ordered coverage roles/functions required")
      if ((cross.engine.SlidingUniqueValues === "true" ? "sliding" : "fixed") !== contract.mode)
        failures.push("crosstable: category mode differs")
      if (id !== "crosstable-local-variable-bindings" && cross.variables.length)
        failures.push("crosstable: unexpected variable")
      if (id === "crosstable-local-variable-bindings" && (
        cross.control_ports?.length !== 1 || cross.control_sockets?.length !== 1 ||
        !cross.control_ports[0]?.Guid || cross.control_ports[0].Guid !== cross.control_sockets[0]?.Guid ||
        cross.variables.length !== 3 || cross.property_bindings?.length !== 3 || cross.output_columns?.length !== 0 ||
        !crossTableBindings.every(field => {
          const variables = cross.variables.filter(v => v.Name === field.name), v = variables[0]
          const bindings = cross.property_bindings?.filter(b => b.Name === `${field.property}.Engine.Root.` && b.PropertyPath === b.Name && b.VariableName === field.name)
          return variables.length === 1 && v?.OriginType === "iotCustom" && v.DataType === field.xmlType &&
            v.default_value?.["{http://www.w3.org/2001/XMLSchema-instance}type"] === field.container && v.default_value.Value === String(field.value) &&
            bindings?.length === 1 && cross.engine[field.property] === String(field.value)
        }))) failures.push("crosstable: own persisted local definitions and three property bindings with automatic output required")
    }
    if (cross && !contract.coverage) {
      const mode = cross.engine.SlidingUniqueValues === "true" ? "sliding" : "fixed"
      if (mode !== contract.mode) failures.push("crosstable: category mode differs")
      const roles = cross.columns.map(c => `${c.Name}:${c.InputColumnInfoName}:${c.UsageType}:${numericType(c.DataType) ? "numeric" : c.DataType}`).sort()
      if (JSON.stringify(roles) !== JSON.stringify(["Amount:Amount:utValue:numeric", "Category:Category:utGroup:dtString", ...contract.keys.map(k=>`${k}:${k}:utActive:dtString`)].sort()))
        failures.push("crosstable: field roles/types differ")
      const keys = cross.columns.filter(c=>c.UsageType === "utActive").sort((a,b)=>Number(a.extension.Order??0)-Number(b.extension.Order??0))
      if (JSON.stringify(keys.map(c=>c.Name))!==JSON.stringify(contract.keys) || keys.some((c,index)=>Number(c.extension.Order??0)!==index))
        failures.push("crosstable: ordered row keys differ")
      const amount = cross.columns.find(c => c.Name === "Amount")
      const aggregates:Record<string,string>={sum:"ctatSum",avg:"ctatAvg",min:"ctatMin",max:"ctatMax"}
      if (JSON.stringify((amount?.extension.AggregationTypes??"").split(/\s+/).sort()) !== JSON.stringify(contract.functions.map(f=>aggregates[f]).sort())) failures.push("crosstable: aggregate differs")
      if (contract.native && cross.columns.some(c=>c.DataType!==(c.Name==="Amount"?"dtFloat":"dtString") || c.DataKind!==(c.Name==="Amount"?"dkContinuous":"dkDiscrete")))
        failures.push("crosstable: real fact and discrete string roles required")
      if (cross.variables.length || cross.columns.some(c => c.extension.NullGroup === "true" || c.extension.OtherGroup === "true"))
        failures.push("crosstable: unexpected variable or extra category")
    }
  }
  if (required.has("graph")) {
    const byId = new Map(xml.nodes.map(n => [`${n.scope}/${n.id}`, n]))
    const edges = new Map<string, string[]>()
    const incoming = new Set<string>()
    for (const link of xml.links) {
      const s = byId.get(`${link.scope}/${link.source.NodeGuid}`), t = byId.get(`${link.scope}/${link.target.NodeGuid}`)
      if (!s || !t || !["DataSet", "DataSource"].includes(s.outputs[link.source.PortGuid!] ?? "") || t.inputs[link.target.PortGuid!] !== "DataSource") {
        failures.push("graph: invalid data port link"); continue
      }
      const key = `${s.scope}/${s.id}`
      const input = `${t.scope}/${t.id}/${link.target.PortGuid}`
      if (incoming.has(input)) failures.push("graph: competing sources for data input")
      incoming.add(input)
      edges.set(key, [...(edges.get(key) ?? []), `${t.scope}/${t.id}`])
    }
    function reaches(a: NodeXml, b: NodeXml) {
      const stack = [`${a.scope}/${a.id}`], seen = new Set<string>()
      while (stack.length) {
        const key = stack.pop()!
        if (key === `${b.scope}/${b.id}`) return true
        if (!seen.has(key)) { seen.add(key); stack.push(...(edges.get(key) ?? [])) }
      }
      return false
    }
    if (imports.length !== 1 || crosses.length !== 1 || exports.length !== 1 || !cross ||
      !reaches(imports[0]!, cross) || !reaches(cross, exports[0]!)) failures.push("graph: import → CrossTable → export required")
    if (xml.nodes.some(n => !["TBGImportTextFile", "TBGCrossTabEngine", "TBGExportTextFile", "TBGSortingEngine"].includes(n.type)))
      failures.push("graph: unsupported helper node")
  }
  return { failures, imports, cross, exports }
}

export function nativePort(node: NodeXml, direction: "input" | "output", kind = "data", index = 0) {
  if (node.type === "TBGModelVariablesComponentEngine" && direction === "output" && kind === "variables" && index === 0)
    return node.ports?.find(port => port.direction === "output" && port.attributes.Name === "UserVariables")?.attributes.Guid
  const pattern = kind === "data"
    ? /^(?:DataSource|DataSet|OutData(?:Out|Extr|Null)?|MainDataSource|JoinedDataSource|DataSourceElse|Clusters|Centers|Loadings|FactorLoadings|Itemsets?|Rules|AssnRules|Responses?|Error(?:s|Desc)?|SummaryTable|Answers|Page|Data|Result|Coefficients|Detailed|Else)[_-]?\d*$/i
    : kind === "variables" ? /^(?:Variables|JoinedVariables|Params|ControlVariables)[_-]?\d*$/i
      : kind === "tree" ? /^DataTree\d*$/i : /^(?:Connection|DBConnection|DataBaseConnection|RestConnection|RestClientConnection)[_-]?\d*$/i
  const ports = (node.ports ?? []).filter(port => (port.direction === direction || port.direction === "service_" + direction) &&
    pattern.test(port.attributes.Name ?? ""))
  const guid = ports[index]?.attributes.Guid
  return guid && ports.filter(port => port.attributes.Guid === guid).length === 1 ? guid : undefined
}

export function nativeLink(from: NodeXml, to: NodeXml, kind = "data", output = 0, input = 0) {
  const source = nativePort(from, "output", kind, output), target = nativePort(to, "input", kind, input)
  if (source && target && from.scope === to.scope)
    return (link: NodeXmlLink) => link.scope === from.scope &&
      link.source.NodeGuid === from.id && link.source.PortGuid === source &&
      link.target.NodeGuid === to.id && link.target.PortGuid === target
  return () => false
}

export function matchesInputFile(filename: string | undefined, suffix: string) {
  const base = path.posix.basename(filename ?? "")
  return base === suffix || base.endsWith(`-${suffix}`)
}

export function matchNativeGraph(nodes: NodeXml[], links: NodeXmlLink[], stages: Record<string, NodeStage>, expected: StageLink[]) {
  const names = Object.keys(stages)
  if (nodes.length !== names.length || links.length !== expected.length || nodes.some(node => !node.id)) return
  const assigned: Record<string, NodeXml> = {}
  function match(index: number): Record<string, NodeXml> | undefined {
    if (index === names.length) return { ...assigned }
    const name = names[index]!, stage = stages[name]!
    for (const node of nodes) {
      if ((node.type !== stage.engine && node.component?.[xsiType] !== stage.engine && !stage.aliases?.some(alias => alias === node.type || alias === node.component?.[xsiType] || alias === node.component?.Id)) ||
        stage.vendor && node.vendor_guid?.toLowerCase() !== stage.vendor ||
        stage.inputFile && !matchesInputFile(node.engine.FileName, stage.inputFile) || Object.values(assigned).includes(node)) continue
      assigned[name] = node
      const resolved = expected.filter(([from, to]) => assigned[from] && assigned[to])
      const matched = resolved.map(([from, to, kind, output, input]) => {
        const candidates = links.filter(nativeLink(assigned[from]!, assigned[to]!, kind, output, input))
        return candidates.length === 1 ? candidates[0] : undefined
      })
      if (matched.every(Boolean) && new Set(matched).size === matched.length) {
        const graph = match(index + 1)
        if (graph) return graph
      }
      delete assigned[name]
    }
  }
  return match(0)
}

import path from "node:path"
import { readNodeXml } from "./node-xml"
import { checkOracle } from "./oracle"

export const genericNodeCaseIds: readonly string[] = [
  "sliding-window-lag", "col-union-positional", "enrich-data-left", "variables-to-table-columns",
]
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

export async function validateGenericNodeArtifacts(taskDir: string, attemptDir: string) {
  const acceptance = await loadAcceptance(taskDir)
  const artifactDir = path.join(attemptDir, "artifact")
  const failures: string[] = []
  if (!(await Bun.file(path.join(artifactDir, "package.lgp")).exists())) return { errors: [], failures: ["missing artifact/package.lgp"] }
  const xml = await readNodeXml(artifactDir)
  if ("invalid" in xml) return { errors: [], failures: [`package: ${xml.invalid}`] }

  const key = (scope: string, id: string) => JSON.stringify([scope, id])
  const nodes = new Map(xml.nodes.map(node => [key(node.scope, node.id), node]))
  const matches = (type: string, fragment: string) => typeof type === "string" && type.toLowerCase().includes(fragment.toLowerCase())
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

  if (acceptance.inputs) {
    const files = ofType(acceptance.inputs.type_fragment).map(id => path.posix.basename(nodes.get(id)?.engine.FileName ?? ""))
    for (const suffix of acceptance.inputs.suffixes)
      if (files.filter(name => name === suffix || name.endsWith(`-${suffix}`)).length !== 1)
        failures.push(`inputs: expected one reader for ${suffix}`)
  }

  const csv = await checkOracle({ dir: taskDir, oracle: "oracle.csv", oracleTolerance: 0 }, artifactDir)
  if (!csv.passed) failures.push(`result: ${csv.error}`)
  const filename = path.posix.basename(resultNode?.engine.FileName ?? "")
  if (!filename.endsWith(".result.csv") || !(await Bun.file(path.join(artifactDir, "results", filename)).exists()))
    failures.push("result: CSV does not match the native export destination")
  return { errors: [], failures }
}

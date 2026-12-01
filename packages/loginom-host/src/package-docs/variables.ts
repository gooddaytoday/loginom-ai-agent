import { child, children, items, readSavedNode, withSavedPackage, type SavedNode, type XmlElement } from "./saved-package-reader.mjs"

const packageVariablesProjectionLimit = 256 * 1024

export async function extractPackageVariables(bytes: Uint8Array) {
  const encoder = new TextEncoder()
  return withSavedPackage(bytes, 16 * 1024 * 1024, async ({ xml, units }) => {
    if ((await xml("PackageInfo.xml"))?.localName !== "PackageInfo") throw Error("PACKAGE_DOCS_PACKAGE_INFO_MISSING")
    const registry = await xml("Variables.xml")
    const elements = registry?.localName === "Variables" ? child(registry, "Elements") : undefined
    const definitions: { name: string; type: string }[] = []
    const defaults: { name: string; value: string }[] = []
    const packageNames = new Set<string>()
    const nonPublic = new Set<string>()
    const registrations = children(elements)
    for (const entry of registrations) {
      const name = entry.getAttribute("Name")
      if (name && !explicitlyVisible(entry)) nonPublic.add(name)
    }
    const framing = { output: { snapshot: { source: "saved", definitionsCoverage: "unavailable",
      defaultsCoverage: "unavailable", usagesCoverage: "partial", definitions: null, defaults: null, usages: [], truncated: false } } }
    let remaining = packageVariablesProjectionLimit - encoder.encode(JSON.stringify(framing)).byteLength
    const append = <Row>(rows: Row[], row: Row) => {
      const length = encoder.encode(JSON.stringify(row)).byteLength + 1
      if (length > remaining) return false
      remaining -= length
      rows.push(row)
      return true
    }
    let defaultsWithheld = false
    let definitionsTruncated = false
    let defaultsTruncated = false
    let registryCoverage: "complete" | "partial" | "unavailable" = elements ? "complete" : "unavailable"
    for (const entry of registrations) {
      const name = entry.getAttribute("Name"), type = entry.getAttribute("DataType")
      if (entry.localName !== "Item" || !name || !type) {
        registryCoverage = "partial"
        continue
      }
      packageNames.add(name)
      if (!definitionsTruncated) definitionsTruncated = !append(definitions, { name, type })
      const value = child(entry, "DefaultValue")
      if (value?.hasAttribute("Value")) {
        if (nonPublic.has(name)) defaultsWithheld = true
        else if (!defaultsTruncated) defaultsTruncated = !append(defaults, { name, value: value.getAttribute("Value") ?? "" })
      }
    }

    const modules = await units()
    const usages: { name: string; kind: "template" | "binding"; scope: "package" | "control" | "unknown"; module: string; branch: string[];
      nodeId: string; nodeLabel: string; parameter: string }[] = []
    let usagesTruncated = false
    for (const module of modules) {
      const unit = await xml(module + "/Unit.xml")
      if (!unit) throw Error("PACKAGE_DOCS_UNIT_MISSING")
      if (usagesTruncated) continue
      const pending = [{ root: child(unit, "WorkFlow"), branch: new Array<string>() }]
      workflows: while (pending.length) {
        const flow = pending.pop()
        if (!flow) break
        const packageTargets = packageVariableTargets(flow.root)
        for (const node of items(child(flow.root, "Nodes"))) {
          const component = child(node, "Component")
          const engine = child(component, "Engine")
          const { guid: nodeId, label: nodeLabel } = nodeIdentity(readSavedNode(node), engine)
          if (!nodeId) continue
          const controlPort = namedPort(child(component, "InputSockets"), "ControlVariables")
          const controlPortID = controlPort?.getAttribute("Guid")
          const linkedToPackage = controlPortID && packageTargets.get(nodeId)?.has(controlPortID)
          const localNames = new Set(items(child(child(child(controlPort, "Socket"), "Variables"), "Elements"))
            .filter((entry) => entry.getAttribute("OriginType") === "iotCustom")
            .map((entry) => entry.getAttribute("Name")))
          const scope = (name: string) => localNames.has(name) ? "control"
            : packageNames.has(name) && linkedToPackage
              ? "package" : controlPort ? "control" : "unknown"
          const location = { module, branch: flow.branch, nodeId, nodeLabel }
          for (const parameter of ["FileName", "TableName"]) {
            const setting = engine?.getAttribute(parameter) ?? ""
            const names = new Set<string>()
            for (const [, name] of setting.matchAll(/%([\p{L}_][\p{L}\p{N}_]*)%/gu)) {
              if (names.has(name)) continue
              names.add(name)
              if (!append(usages, { ...location, name, parameter, kind: "template", scope: scope(name) })) {
                usagesTruncated = true
                break workflows
              }
            }
          }
          for (const binding of items(child(child(component, "PropBinder"), "PropertyBindSavers"))) {
            const name = binding.getAttribute("VariableName"), parameter = binding.getAttribute("PropertyPath")
            if (name && parameter && !append(usages, { ...location, name, parameter, kind: "binding", scope: scope(name) })) {
              usagesTruncated = true
              break workflows
            }
          }
          const inner = child(child(engine, "ModelUnit"), "WorkFlow")
          if (inner) pending.push({ root: inner, branch: [...flow.branch, nodeLabel] })
        }
      }
    }
    return { source: "saved" as const, usagesCoverage: "partial" as const,
      definitionsCoverage: definitionsTruncated ? "partial" as const : registryCoverage,
      definitions: elements ? definitions : null,
      defaultsCoverage: defaultsWithheld || defaultsTruncated ? "partial" as const : registryCoverage,
      defaults: elements ? defaults : null, usages, truncated: definitionsTruncated || defaultsTruncated || usagesTruncated }
  }, "PACKAGE_VARIABLES_XML_LIMIT")
}

function explicitlyVisible(entry: XmlElement) {
  const flags = ["Hidden", "IsHidden"].filter((name) => entry.hasAttribute(name)).map((name) => entry.getAttribute(name))
  return flags.length > 0 && flags.every((flag) => flag === "false" || flag === "0")
}

function namedPort(ports: XmlElement | undefined, name: string) {
  return items(ports).find((port) => port.getAttribute("Name") === name)
}

function packageVariableTargets(flow: XmlElement | undefined) {
  const targets = new Map<string, Set<string>>()
  const variables = items(child(flow, "ServiceNodes")).find((node) => node.getAttribute("Name") === "VariablesNode")
  const nodeID = variables?.getAttribute("Guid")
  const portID = namedPort(child(child(variables, "Component"), "OutputSockets"), "PackageVariables")?.getAttribute("Guid")
  if (!nodeID || !portID) return targets
  for (const link of [...items(child(flow, "ServiceLinks")), ...items(child(flow, "Links"))]) {
    const source = child(link, "SourcePort"), target = child(link, "TargetPort")
    if (source?.getAttribute("NodeGuid") !== nodeID || source.getAttribute("PortGuid") !== portID) continue
    const targetNode = target?.getAttribute("NodeGuid"), targetPort = target?.getAttribute("PortGuid")
    if (!targetNode || !targetPort) continue
    const ports = targets.get(targetNode) ?? new Set<string>()
    ports.add(targetPort)
    targets.set(targetNode, ports)
  }
  return targets
}

export function nodeIdentity(identity: SavedNode, engine?: XmlElement) {
  const engine_type = engine?.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "type") || engine?.getAttribute("type") || ""
  const { guid, name, display_name } = identity
  return { guid, name, display_name, label: identity.label || engine_type || guid.slice(0, 8), engine_type }
}

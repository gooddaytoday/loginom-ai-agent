// This module also runs in the browser for local package previews (package-schema.ts).
import { createRedactor } from "../../../loginom-runtime/client/lib/redact.mjs"
import type { PackageReviewSchemas } from "../package-review"
import {
  child, children, items, normalizePackageGuid, readSavedNode, readSavedWorkflow, withSavedPackage,
  type SavedNode, type SavedWorkflow, type XmlElement,
} from "../../../loginom-runtime/client/lib/saved-package-reader.mjs"

const portNames: Record<string, string> = {
  "58f7e6c3-511e-39d7-8853-036e0a1a7612": "DataSet",
  "9dc72a3f-56bf-3bfc-84ec-f979daf4da6b": "DataSource",
  "4ba0e2c2-69ad-3a32-bbdc-75714efe7a51": "DataSource",
  "00bd0b43-e4b5-3ac1-b95a-ac1bee14f858": "SynchronizationInputPort",
  "ca080ff0-2342-32b0-b480-586f9747bace": "SynchronizationOutputPort",
  "d252e390-f72d-36c4-97fc-60d86186c3c6": "Variables",
  "b671426b-642b-3e7c-b9a9-9653573f3199": "Variables",
  "455b65c3-0587-3a9c-b47e-9b0d285bff3c": "ControlVariables",
  "78ce58f4-e818-3754-bc2e-6af868677420": "Connection",
}

export type PackageStructure = Awaited<ReturnType<typeof extractPackageBytes>>

type ReviewNodeFacts = Omit<PackageReviewSchemas["before"]["nodes"][number], "guid" | "label">
type ReviewNode = {
  guid: string
  label: string
  x: number
  y: number
  settings: string
  columns: Awaited<ReturnType<typeof columnSettings>>
  fileFingerprint?: string
  rawFilterConditions?: ReturnType<typeof readFilterCondition>[]
  facts: ReviewNodeFacts
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function attributeValues(element?: XmlElement, except?: string) {
  return JSON.stringify(Array.from(element?.attributes ?? []).filter(({ localName }) => localName !== except)
    .map(({ namespaceURI, localName, value }) => [namespaceURI, localName, value]).sort())
}

/**
 * A setting as the file keeps it, without the indentation between its elements: that one follows the depth of the node,
 * which changes when Loginom collapses the node into a submodel. Text inside an element is compared as it is.
 */
function settingText(element: XmlElement): string {
  const nested = children(element)
  const indentedOnly = Array.from(element.childNodes).every(({ nodeType, nodeValue }) =>
    nodeType === 1 || (nodeType === 3 && /^[ \t\r\n]*$/.test(nodeValue ?? "")))
  if (!nested.length || !indentedOnly) return String(element)
  return `<${element.localName}${attributeValues(element)}>${nested.map(settingText).join("")}</${element.localName}>`
}

/** What a node sets in its input and output columns, by the field that each comes from, in the order in which the node has them. */
async function columnSettings(component: XmlElement | undefined, engine: XmlElement | undefined) {
  const tables = (section: string) => items(child(component, section)).map((socket) => child(child(socket, "Socket"), "DataSource"))
  const inputs = tables("InputSockets").flatMap((table, input) =>
    items(child(table, "ColumnDefs")).map((column) => {
      const name = column.getAttribute("Name") ?? ""
      const source = column.getAttribute("InputColumnInfoName") || name
      const usage = column.getAttribute("UsageType") ?? ""
      const extensions = items(child(column, "Extensions")).flatMap((item) => child(item, "Extension") ?? [])
      return {
        key: JSON.stringify(["input", input, source]),
        group: `input ${usage}`,
        order: Number(extensions[0]?.getAttribute("Order") ?? 0),
        own: JSON.stringify([usage, name === source ? "" : name,
          extensions.map((extension) => [attributeValues(extension, "Order"), children(extension).map(settingText)])]),
        // A kind without extensions lists only the columns that its engine names, and not always all of them.
        used: extensions.length > 0 && usage !== "" && usage !== "utUseless",
      }
    }))
  // An output that does not follow its source lists every field and gets a new one only by hand, but the fields of a sliding
  // cross table come from the data. One that follows lists only the fields that the node changed. Both name those left out,
  // and in the first kind that can be a new field that nobody has chosen yet.
  const outputs = tables("OutputSockets").flatMap((table, output) => {
    const manual = table?.getAttribute("SyncThroughColumns") !== "true"
    const key = (field: string | null) => JSON.stringify(["output", output, field])
    return [
      { key: key(null), group: "output", order: 0, own: `manual ${manual}`, used: false },
      ...items(child(table, "PatternDefs")).map((field) =>
        ({ key: key(field.getAttribute("Name")), group: "left out", order: 0, own: "left out", used: !manual })),
      ...items(child(table, "ColumnDefs")).map((column, index) => {
        const name = column.getAttribute("Name")
        const mapping = child(child(items(child(column, "Extensions"))[0], "Extension"), "Mapping")
        const custom = column.getAttribute("OriginType") === "iotCustom"
        return {
          key: key(mapping?.getAttribute("Source") || name),
          group: `shown ${output}`,
          order: manual ? index : 0,
          own: custom ? JSON.stringify(["shown", name, column.getAttribute("DisplayName")]) : "shown",
          used: custom || (manual && engine?.getAttribute("SlidingUniqueValues") !== "true"),
        }
      }),
    ]
  })
  // After its source changes the type of a field that the node uses, Loginom adds the field once more as an unused column.
  const ordered = [...inputs, ...outputs]
    .filter(({ key, used }, _, all) => used || !all.some((other) => other.used && other.key === key))
    .toSorted((a, b) => a.group.localeCompare(b.group) || a.order - b.order || a.key.localeCompare(b.key))
  return new Map(await Promise.all(ordered.map(async ({ key, own, used }) => [key, { own: await sha256Hex(own), used }] as const)))
}

/** The key of a node whose GUID is repeated in the package: `owner` is the submodel or module that holds the node. */
export function repeatedNodeKey(guid: string, owner: string) {
  return `${guid}@${normalizePackageGuid(owner)}`
}

/**
 * Loginom gives the scenario variables and the boundary nodes of a submodel the same GUID in every workflow. A GUID that
 * is repeated in any of the packages gets the key above in all of them; every other node keeps its plain GUID.
 */
export async function reviewGraphs(packages: readonly Uint8Array[]) {
  const read = await Promise.all(packages.map(readReviewGraph))
  const repeated = new Set(read.flatMap(({ nodes }) =>
    nodes.map(({ node }) => node.guid).filter((guid, index, all) => all.indexOf(guid) !== index)))
  const key = (guid: string, owner: string) => (repeated.has(guid) ? repeatedNodeKey(guid, owner) : guid)

  return read.map((graph) => {
    const nodes = new Map(graph.nodes.map(({ owner, node }) => {
      const guid = key(node.guid, owner)
      return [guid, { ...node, guid }]
    }))
    const links = new Map(graph.links.map(({ owner, link }) => {
      const source = key(link.source_node_guid, owner)
      // A service link may start outside the workflow, at a module connection or at a node of another package: no owner holds it.
      const source_node_guid = link.service && !nodes.has(source) ? link.source_node_guid : source
      const target_node_guid = key(link.target_node_guid, owner)
      return [
        JSON.stringify([source_node_guid, link.source_port_guid, target_node_guid, link.target_port_guid]),
        { ...link, source_node_guid, target_node_guid },
      ]
    }))

    if (nodes.size !== graph.nodes.length || links.size !== graph.links.length ||
        [...links.values()].some((link) => !nodes.has(link.target_node_guid) || (!link.service && !nodes.has(link.source_node_guid))))
      throw Error("PACKAGE_REVIEW_GRAPH_UNAVAILABLE")
    return { nodes, links }
  })
}

function readReviewGraph(bytes: Uint8Array) {
  return withSavedPackage(bytes, 16 * 1024 * 1024, async ({ xml, units }) => {
    const nodes: { owner: string; node: ReviewNode }[] = []
    const links: { owner: string; link: SavedWorkflow["links"][number] }[] = []

    const captions = columnCaptions(packageColumns(await Promise.all(
      (await units()).map(async (path) => child(await xml(path + "/Unit.xml"), "WorkFlow")))))

    async function register(node: SavedNode, owner: string) {
      const component = child(node.element, "Component")
      const engine = child(component, "Engine")
      const { guid, label, engine_type } = nodeIdentity(node, engine)
      const position = child(node.element, "Position")
      const x = Number(position?.getAttribute("Left") ?? 0)
      const y = Number(position?.getAttribute("Top") ?? 0)

      if (!guid || !Number.isFinite(x) || !Number.isFinite(y))
        throw Error("PACKAGE_REVIEW_GRAPH_UNAVAILABLE")
      const file = engine_type === "TBGImportTextFile" && engine?.hasAttribute("FileName")
        ? engine.getAttribute("FileName")
        : undefined
      const fileFingerprint = file == null ? undefined : await sha256Hex(file)
      const filter = engine_type === "TBGFilterDataEngine" ? child(engine, "Filter") : undefined
      const rawFilterConditions = filter && items(filter).map(readFilterCondition)
      const facts = reviewNodeFacts(node.element, component, engine, engine_type, file, rawFilterConditions, captions)
      const settings = await sha256Hex(
        // A cross table that has collected its categories says so here; its setting is SlidingUniqueValues.
        attributeValues(engine, "Trained") +
        children(engine).filter((field) => field.localName !== "ModelUnit").map(settingText).join("") +
        JSON.stringify(items(child(child(component, "PropBinder"), "PropertyBindSavers")).map(settingText).sort()) +
        JSON.stringify([facts.grouping_fields, facts.ports]),
      )
      const columns = await columnSettings(component, engine)
      nodes.push({ owner, node: { guid, label: label.slice(0, 160), x, y, settings, columns, fileFingerprint, rawFilterConditions, facts } })
    }

    async function visit(graph: SavedWorkflow, owner: string) {
      if (!graph.root) throw Error("PACKAGE_REVIEW_GRAPH_UNAVAILABLE")

      for (const node of graph.nodes) {
        await register(node, owner)
        if (node.submodel) await visit(node.submodel, node.guid)
      }
      for (const element of items(child(graph.root, "ServiceNodes"))) await register(readSavedNode(element), owner)

      for (const link of graph.links) {
        if (!link.source_node_guid || !link.target_node_guid || !link.source_port_guid || !link.target_port_guid)
          throw Error("PACKAGE_REVIEW_GRAPH_UNAVAILABLE")
        links.push({ owner, link })
      }
    }

    const paths = await units()

    if (!paths.length || paths.length > 50) throw Error("PACKAGE_REVIEW_GRAPH_UNAVAILABLE")

    for (const path of paths) {
      const module = (await xml(path + "/Info.xml"))?.getAttribute("Guid") || path.split("/").at(-1)!
      await visit(readSavedWorkflow(child(await xml(path + "/Unit.xml"), "WorkFlow"), 12), module)
    }
    return { nodes, links }
  })
}

// Only settings that the card can show belong in the saved history projection.
function reviewNodeFacts(
  node: XmlElement,
  component: XmlElement | undefined,
  engine: XmlElement | undefined,
  type: string,
  file: string | null | undefined,
  rawFilterConditions: ReviewNode["rawFilterConditions"],
  captions: ReadonlyMap<string, string | null>,
): ReviewNodeFacts {
  const field_labels = fieldLabels(component, engine, type, captions)
  const filter_conditions = rawFilterConditions?.map((condition) => {
    const { field, relation, join } = condition
    const value = redactFilterValue(field, condition.value)
    const lower_bound = redactFilterValue(field, condition.lower_bound)
    const upper_bound = redactFilterValue(field, condition.upper_bound)
    return {
      field,
      relation,
      join,
      value,
      ...(lower_bound !== null && { lower_bound }),
      ...(upper_bound !== null && { upper_bound }),
    }
  })
  const grouping_fields: ReviewNodeFacts["grouping_fields"] = type === "TBGGroupDataEngine"
    ? items(child(component, "InputSockets")).flatMap((input) =>
        items(child(child(child(input, "Socket"), "DataSource"), "ColumnDefs")).flatMap((column) => {
          const usage = column.getAttribute("UsageType")
          const field = column.getAttribute("InputColumnInfoName") || column.getAttribute("Name")
          if (!field || (usage !== "utGroup" && usage !== "utValue")) return []
          const extension = items(child(column, "Extensions")).map((item) => child(item, "Extension"))
            .find((value) => value?.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "type") === "TBGGroupDataColumnDefExtension")
          return [{ field, role: usage === "utGroup" ? "group" : "measure", functions: extension?.getAttribute("GroupFunctions") || null }]
        }),
      )
    : undefined
  const separator = type === "TBGImportTextFile" ? engine?.getAttribute("DelimiterChar") : undefined
  const text_import: { file_or_url?: string; column_separator?: string } = {}
  if (file != null) text_import.file_or_url = reviewImportSource(file)
  if (separator != null) text_import.column_separator = separator
  const rows = readRowSettings(engine, type)
  const expressions = rows.expressions?.map(({ name, expression }) =>
    ({ name, expression: redactFilterValue(name, expression) ?? expression }))
  const ports = (section: string, direction: "input" | "output") =>
    nodePorts(node, section).map(({ guid, display_name }) => ({ guid, name: display_name, direction }))
  return {
    ...(type && { component: type }),
    ports: [...ports("InputPorts", "input"), ...ports("OutputPorts", "output"),
      ...ports("ServiceInputPorts", "input"), ...ports("ServiceOutputPorts", "output")],
    ...(filter_conditions && { filter_conditions }),
    ...(grouping_fields && { grouping_fields }),
    ...(Object.keys(text_import).length && { text_import }),
    ...rows,
    ...(expressions && { expressions }),
    ...(field_labels.length && { field_labels }),
  }
}

function readFilterCondition(item: XmlElement) {
  const operand = (name: string) => child(item, name)?.textContent ?? (item.hasAttribute(name) ? item.getAttribute(name) : null)
  return {
    field: item.getAttribute("Name") ?? "",
    relation: item.getAttribute("RelationType") ?? "",
    join: item.getAttribute("ConcatenationType") || null,
    value: operand("CompareValue"),
    lower_bound: operand("CompareValueLowerBound"),
    upper_bound: operand("CompareValueUpperBound"),
  }
}

function redactFilterValue(field: string, raw: string | null) {
  if (raw === null) return null

  const key = field.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/(^|_)(пароль|токен|секрет)(?=_|$)/giu, "$1password")
    .replace(/(^|_)(ключ_доступа|ключ_api|api_ключ|(?:секретный|закрытый|приватный)_ключ)(?=_|$)/giu, "$1api_key")
  const cleaned = createRedactor([], { logQueries: true }).redact({ [key]: raw })
  if (!cleaned || typeof cleaned !== "object") return "[redacted]"
  const value: unknown = Object.getOwnPropertyDescriptor(cleaned, key)?.value
  return typeof value === "string" ? value : "[redacted]"
}

function reviewImportSource(file: string) {
  const entries = file.replace(/[\t\r\n]/g, "").split("|")
  const firstUrl = entries.findIndex((entry) => /^(?:\/\/|https?:|[a-z][a-z\d+.-]*:\/\/)/i.test(entry.trim()))
  if (firstUrl < 0) return file

  // A pipe after a URL starts can also belong to its credentials, query, or fragment.
  const local = entries.slice(0, firstUrl)
  const value = entries[firstUrl].trim()
  const hasRemainder = firstUrl + 1 < entries.length
  const authorityEndsBeforePipe = /^(?:https?:)?\/{2}[^/\\?#]+[/\\?#]/i.test(value)
  if (hasRemainder && !authorityEndsBeforePipe) return local.join("|")
  const protocolRelative = value.startsWith("//")
  const url = URL.parse(value, protocolRelative ? "https://example.invalid" : undefined)
  if (url && (url.protocol === "http:" || url.protocol === "https:")) {
    local.push(`${protocolRelative ? `//${url.host}` : url.origin}${url.pathname}`)
  }
  return local.join("|")
}

function nodePorts(node: XmlElement, section: string) {
  return items(child(node, section)).map((port) => {
    const guid = port.getAttribute("Guid") ?? ""
    const name = port.getAttribute("Name") || portNames[guid.toLowerCase()] || ""
    return { guid, name, display_name: port.getAttribute("DisplayName") || name }
  })
}

export async function extractPackageBytes(
  fileName: string,
  bytes: Uint8Array,
  { xmlBudget, includeTextImport = false, signal }: { xmlBudget?: number; includeTextImport?: boolean; signal?: AbortSignal } = {},
) {
  return withSavedPackage(bytes, xmlBudget, async ({ xml, units }) => {
    const info = await xml("PackageInfo.xml")
    if (!info) throw Error("PACKAGE_DOCS_PACKAGE_INFO_MISSING")
    const references = await xml("References.xml")
    const external = [references, ...Array.from(references?.getElementsByTagName("*") ?? [])]
      .filter((element): element is XmlElement => !!element && element.localName === "Item")
      .map((element) => element.getAttribute("Name") || element.getAttribute("DisplayName") || element.getAttribute("Path") || "")
      .filter(Boolean)
    const modules = await Promise.all((await units()).map(async (base, number) => {
      const metadata = await xml(base + "/Info.xml")
      const unit = await xml(base + "/Unit.xml")
      if (!unit) throw Error("PACKAGE_DOCS_UNIT_MISSING")
      const body = workflow(
        readSavedWorkflow(child(unit, "WorkFlow"), xmlBudget === undefined ? undefined : 32),
        base,
        includeTextImport,
      )
      const stats = statistics(body)
      const views = items(child(child(unit, "ModelViews"), "Nodes")).map((node) => {
        const entry = nodeEntry(readSavedNode(node), base, 0)
        return { guid: entry.guid, label: entry.label, engine_type: entry.engine_type, service_name: entry.service_name }
      })
      return { id: base.split("/").at(-1)!, index: number + 1,
        name: metadata?.getAttribute("Name") ?? `Unit${number + 1}`,
        display_name: metadata?.getAttribute("DisplayName") ?? `Модуль${number + 1}`,
        guid: metadata?.getAttribute("Guid") ?? "", stats, view_nodes: views, ...body }
    }))
    const total = (key: keyof ReturnType<typeof statistics>) => modules.reduce((sum, module) => sum + module.stats[key], 0)
    const extensionStart = fileName.lastIndexOf(".")
    const fileStem = extensionStart > 0 && fileName !== ".." ? fileName.slice(0, extensionStart) : fileName
    return {
      schema_version: "package_docs.structure.v1",
      package: { file_name: fileName, name: info.getAttribute("Name") ?? fileStem,
        application_version: info.getAttribute("ApplicationVersion") ?? "", guid: info.getAttribute("Guid") ?? "", external_references: external },
      stats: { modules: modules.length, notes: total("notes"), nodes: total("nodes"), submodels: total("submodels"),
        programming_nodes: total("programming_nodes"), reference_nodes: total("reference_nodes"), derived_nodes: total("derived_nodes") },
      modules, unique_engine_types: [...new Set(modules.flatMap((module) => workflowBodies(module).flatMap((body) => body.workflow_nodes.map((node) => node.engine_type))).filter(Boolean))].toSorted(),
    }
  }, undefined, signal)
}

function readTextImport(engine: XmlElement | undefined) {
  if (!engine) return
  const file_or_url = engine.hasAttribute("FileName") ? engine.getAttribute("FileName") : null
  const column_separator = engine.hasAttribute("DelimiterChar") ? engine.getAttribute("DelimiterChar") : null
  if (file_or_url === null && column_separator === null) return
  return {
    ...(file_or_url !== null ? { file_or_url } : {}),
    ...(column_separator !== null ? { column_separator } : {}),
  }
}

const packageVariablesProjectionLimit = 256 * 1024

export async function extractPackageVariables(bytes: Uint8Array) {
  return withSavedPackage(bytes, 16 * 1024 * 1024, async ({ xml, units }) => {
    const info = await xml("PackageInfo.xml")
    if (info?.localName !== "PackageInfo") throw Error("PACKAGE_DOCS_PACKAGE_INFO_MISSING")
    // Loginom 7.4.2 saves package variable values under Value and omits Hidden on visible entries.
    const usesNativeVariableValues = info.getAttribute("ApplicationVersion") === "7.4.2"
    const registry = await xml("Variables.xml")
    const elements = registry?.localName === "Variables" ? child(registry, "Elements") : undefined
    const definitions: { name: string; type: string }[] = []
    const defaults: { name: string; value: string }[] = []
    const packageNames = new Set<string>()
    const nonPublic = new Set<string>()
    const registrations = children(elements)
    for (const entry of registrations) {
      const name = entry.getAttribute("Name")
      if (name && !visiblePackageVariable(entry, usesNativeVariableValues)) nonPublic.add(name)
    }
    const framing = { output: { snapshot: { source: "saved", definitionsCoverage: "unavailable",
      defaultsCoverage: "unavailable", usagesCoverage: "partial", definitions: null, defaults: null, usages: [], truncated: false } } }
    const utf8 = new TextEncoder()
    let remaining = packageVariablesProjectionLimit - utf8.encode(JSON.stringify(framing)).byteLength
    const append = <Row>(rows: Row[], row: Row) => {
      const length = utf8.encode(JSON.stringify(row)).byteLength + 1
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
      const value = child(entry, "DefaultValue") ?? (usesNativeVariableValues ? child(entry, "Value") : undefined)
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

function visiblePackageVariable(entry: XmlElement, usesNativeVariableValues: boolean) {
  const flags = ["Hidden", "IsHidden"].filter((name) => entry.hasAttribute(name)).map((name) => entry.getAttribute(name))
  if (flags.length) return flags.every((flag) => flag === "false" || flag === "0")
  return usesNativeVariableValues && entry.localName === "Item" &&
    !child(entry, "DefaultValue") && child(entry, "Value")?.hasAttribute("Value") === true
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

function nodeIdentity(identity: SavedNode, engine?: XmlElement) {
  const engine_type = engine?.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "type") || engine?.getAttribute("type") || ""
  const { guid, name, display_name } = identity
  return { guid, name, display_name, label: identity.label || engine_type || guid.slice(0, 8), engine_type }
}

const maxFormula = 1000
const maxRows = 50

/** Column name to the one caption the package gives it; a name captioned two ways has none. */
function columnCaptions(columns: Iterable<XmlElement>) {
  const captions = new Map<string, string | null>()
  for (const column of columns) {
    const name = column.getAttribute("Name")
    const label = column.getAttribute("DisplayName")?.slice(0, 160)
    if (!name || !label || label === name) continue
    captions.set(name, captions.has(name) && captions.get(name) !== label ? null : label)
  }
  return captions
}

function packageColumns(roots: readonly (XmlElement | undefined)[]) {
  return roots.flatMap((root) => Array.from(root?.getElementsByTagName("*") ?? [])
    .filter((element) => element.localName === "ColumnDefs")
    .flatMap((element) => items(element)))
}

/** The captions of the columns a node's settings name; the node's own definitions come before the package's. */
function fieldLabels(component: XmlElement | undefined, engine: XmlElement | undefined, type: string,
  captions: ReadonlyMap<string, string | null>) {
  const filter = type === "TBGFilterDataEngine" ? items(child(engine, "Filter")) : []
  const inputs = items(child(component, "InputSockets")).flatMap((input) =>
    items(child(child(child(input, "Socket"), "DataSource"), "ColumnDefs")))
  const rows = readRowSettings(engine, type)
  const names = new Set([
    ...filter.map((entry) => entry.getAttribute("Name")),
    ...(type === "TBGGroupDataEngine" ? inputs.filter((column) => ["utGroup", "utValue"].includes(column.getAttribute("UsageType") ?? ""))
      .map((column) => column.getAttribute("InputColumnInfoName") || column.getAttribute("Name")) : []),
    ...(rows.join_keys?.flatMap((key) => [key.left, key.right]) ?? []),
    ...(rows.sort_fields?.map((entry) => entry.field) ?? []),
  ])
  const own = columnCaptions([...inputs, ...filter])
  return [...names].flatMap((name) => {
    const label = name ? own.get(name) ?? captions.get(name) : undefined
    return name && label ? [{ name, label }] : []
  })
}

/** The settings a person reads in words: calculator formulas, join keys and sorting. */
function readRowSettings(engine: XmlElement | undefined, type: string) {
  if (type === "TBGCalcData") {
    const expressions = items(child(engine, "Expressions")).slice(0, maxRows).flatMap((entry) => {
      const name = entry.getAttribute("DisplayName") || entry.getAttribute("Name")
      const text = entry.getAttribute("Expression")
      if (!name || !text) return []
      return [{ name, expression: text.length > maxFormula ? text.slice(0, maxFormula) + "…" : text }]
    })
    return expressions.length ? { expressions } : {}
  }
  if (type === "TBGJoinDataEngine") {
    const join_keys = items(child(engine, "Links")).slice(0, maxRows).flatMap((entry) => {
      const left = child(entry, "Left")?.getAttribute("Name")
      const right = child(entry, "Right")?.getAttribute("Name")
      return left && right ? [{ left, right }] : []
    })
    return join_keys.length ? { join_keys } : {}
  }
  if (type === "TBGSortingEngine") {
    const sort_fields = items(child(engine, "SortingColumns")).slice(0, maxRows).flatMap((entry) => {
      const field = entry.getAttribute("Name")
      return field ? [{ field, descending: entry.getAttribute("SortDirection") === "sdDesc" }] : []
    })
    return sort_fields.length ? { sort_fields } : {}
  }
  return {}
}

function nodeEntry(identity: SavedNode, path: string, depth: number, includeTextImport = false,
  captions: ReadonlyMap<string, string | null> = new Map()) {
  const node = identity.element
  const component = child(node, "Component")
  const engine = child(component, "Engine") ?? component
  const { guid, name, display_name, label, engine_type } = nodeIdentity(identity, engine)
  const service_name = engine_type === "TBGModelGenericComponentEngine" ? "Подмодель" : engine_type.replace(/^TBG/, "") || name || "Узел"
  const ports = (section: string) => items(child(node, section)).map((port) => {
    const guid = port.getAttribute("Guid") ?? ""
    const name = port.getAttribute("Name") || portNames[guid.toLowerCase()] || ""
    return { guid, name, display_name: port.getAttribute("DisplayName") || name }
  })
  const expressions = engine_type === "TBGCalcData" ? items(child(engine, "Expressions")).map((expression) => ({
    Name: expression.getAttribute("Name") ?? "", DataType: expression.getAttribute("DataType") ?? "", Expression: expression.getAttribute("Expression") ?? "",
  })) : []
  const point = child(node, "Position")
  const left = point?.getAttribute("Left"), top = point?.getAttribute("Top")
  const position = left?.trim() && top?.trim() && Number.isFinite(Number(left)) && Number.isFinite(Number(top))
    ? { x: Number(left), y: Number(top) }
    : undefined
  const filter = engine_type === "TBGFilterDataEngine" && child(engine, "Filter")
  // An interval condition keeps both of its bounds in elements of their own instead of `CompareValue`.
  const operand = (item: XmlElement, name: string) =>
    child(item, name)?.textContent ?? (item.hasAttribute(name) ? item.getAttribute(name) : null)
  const filter_conditions = filter ? items(filter).map((item) => {
    const lower_bound = operand(item, "CompareValueLowerBound")
    const upper_bound = operand(item, "CompareValueUpperBound")
    return {
      field: item.getAttribute("Name") ?? "",
      relation: item.getAttribute("RelationType") ?? "",
      join: item.getAttribute("ConcatenationType") || null,
      value: operand(item, "CompareValue"),
      ...(lower_bound !== null || upper_bound !== null ? { lower_bound, upper_bound } : {}),
    }
  }) : undefined
  const grouping = engine_type === "TBGGroupDataEngine" ? items(child(component, "InputSockets")).flatMap((input) =>
    items(child(child(child(input, "Socket"), "DataSource"), "ColumnDefs")).flatMap((column) => {
      const usage = column.getAttribute("UsageType")
      const field = column.getAttribute("InputColumnInfoName") || column.getAttribute("Name")
      if (!field || (usage !== "utGroup" && usage !== "utValue")) return []
      const extension = items(child(column, "Extensions")).map((item) => child(item, "Extension"))
        .find((value) => value?.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "type") === "TBGGroupDataColumnDefExtension")
      return [{ field, role: usage === "utGroup" ? "group" as const : "measure" as const,
        functions: extension?.getAttribute("GroupFunctions") || null }]
    }),
  ) : undefined
  const text_import = includeTextImport && engine_type === "TBGImportTextFile" ? readTextImport(engine) : undefined
  const field_labels = includeTextImport ? fieldLabels(component, engine, engine_type, captions) : []
  return { guid, name, display_name, label, service_name, engine_type,
    ...(text_import ? { text_import } : {}),
    ...(includeTextImport ? readRowSettings(engine, engine_type) : {}),
    ...(includeTextImport && field_labels.length ? { field_labels } : {}),
    ...(position ? { position } : {}),
    ...(filter_conditions ? { filter_conditions } : {}),
    ...(grouping ? { grouping_fields: grouping } : {}),
    vendor_guid: node.getAttribute("VendorGuid") ?? "",
    input_ports: ports("InputPorts"), output_ports: ports("OutputPorts"), service_input_ports: ports("ServiceInputPorts"), service_output_ports: ports("ServiceOutputPorts"),
    settings_main: Object.fromEntries([
      ...Array.from(engine?.attributes ?? []).filter((attribute) =>
        !["type", "Guid"].includes(attribute.localName) && attribute.namespaceURI !== "http://www.w3.org/2000/xmlns/" && attribute.value && attribute.value.length < 500)
        .map((attribute) => [attribute.localName, attribute.value]),
      ...(expressions.length ? [["Expressions", JSON.stringify(expressions)]] : []),
    ]),
    path, depth, hierarchy_token: `${label}:${service_name}:${guid}` }
}

type Workflow = {
  workflow_nodes: ReturnType<typeof nodeEntry>[]
  links: { source_node_guid: string; source_port_guid: string; target_node_guid: string; target_port_guid: string;
    source_label: string; target_label: string; source_port_name: string; target_port_name: string; readable: string }[]
  hierarchy: { Source: string | null; Target: string | null }[]
  notes: string[]
  submodels: (Workflow & { label: string; guid: string; depth: number; path: string })[]
}

function workflow(graph: SavedWorkflow, path: string, includeTextImport: boolean, depth = 0,
  inherited?: ReadonlyMap<string, string | null>): Workflow {
  const captions = inherited ?? (includeTextImport ? columnCaptions(packageColumns([graph.root])) : new Map())
  const workflow_nodes = graph.nodes.map((node) => nodeEntry(node, path, depth, includeTextImport, captions))
  const nodes = new Map(workflow_nodes.map((node) => [node.guid, node]))
  const portName = (node: ReturnType<typeof nodeEntry> | undefined, guid: string) =>
    node && [...node.input_ports, ...node.output_ports, ...node.service_input_ports, ...node.service_output_ports].find((port) => port.guid.toLowerCase() === guid.toLowerCase())?.display_name || portNames[guid.toLowerCase()] || ""
  const links = graph.links.map(({ source_node_guid, source_port_guid, target_node_guid, target_port_guid }) => {
    const from = nodes.get(source_node_guid), to = nodes.get(target_node_guid)
    const source_port_name = portName(from, source_port_guid), target_port_name = portName(to, target_port_guid)
    return { source_node_guid, source_port_guid, target_node_guid, target_port_guid, source_label: from?.label ?? "", target_label: to?.label ?? "",
      source_port_name, target_port_name, readable: `${from?.label ?? source_node_guid}.${source_port_name || "?"} → ${to?.label ?? target_node_guid}.${target_port_name || "?"}` }
  })
  const hierarchy = links.map((link) => ({ Source: nodes.get(link.source_node_guid)?.hierarchy_token ?? null, Target: nodes.get(link.target_node_guid)?.hierarchy_token ?? null }))
  const sources = new Set(hierarchy.map((link) => link.Source).filter(Boolean)), targets = new Set(hierarchy.map((link) => link.Target).filter(Boolean))
  for (const node of workflow_nodes) {
    if (!targets.has(node.hierarchy_token)) hierarchy.push({ Source: null, Target: node.hierarchy_token })
    if (!sources.has(node.hierarchy_token)) hierarchy.push({ Source: node.hierarchy_token, Target: null })
  }
  const submodels = graph.nodes.flatMap((node, index) => {
    const entry = workflow_nodes[index]
    if (entry.engine_type !== "TBGModelGenericComponentEngine") return []
    const nested = path + "/" + entry.label
    return [{ label: entry.label, guid: entry.guid, depth: depth + 1, path: nested, ...workflow(node.submodel ?? readSavedWorkflow(), nested, includeTextImport, depth + 1, captions) }]
  })
  const noteFields = ["Text", "Caption", "Comment", "Description"]
  const notes = children(child(graph.root, "Annotations")).flatMap((item) => {
    const texts = [item, ...Array.from(item.getElementsByTagName("*"))].flatMap((element) => [
      ...(noteFields.includes(element.localName) && leadingText(element) ? [leadingText(element)] : []),
      ...noteFields.map((name) => element.getAttribute(name)?.trim() ?? "").filter(Boolean),
    ])
    if (leadingText(item)) texts.push(leadingText(item))
    const text = [...new Set(texts)].join(" ").trim()
    return text ? [text] : []
  })
  return { workflow_nodes, links, hierarchy, notes, submodels }
}

function leadingText(element: XmlElement) {
  // ElementTree .text excludes descendants and text following a child element.
  const nodes = Array.from(element.childNodes)
  const first = nodes.findIndex((node) => node.nodeType === 1)
  return nodes.slice(0, first < 0 ? undefined : first).filter((node) => [3, 4].includes(node.nodeType))
    .map((node) => node.nodeValue ?? "").join("").trim()
}

function workflowBodies(body: Workflow): Workflow[] { return [body, ...body.submodels.flatMap(workflowBodies)] }

function statistics(body: Workflow) {
  const bodies = workflowBodies(body)
  const nodes = bodies.flatMap((body) => body.workflow_nodes)
  return { notes: bodies.reduce((sum, body) => sum + body.notes.length, 0), nodes: nodes.length,
    submodels: bodies.reduce((sum, body) => sum + body.submodels.length, 0),
    programming_nodes: nodes.filter((node) => /JavaScript|Python|JS$/.test(node.engine_type)).length,
    reference_nodes: nodes.filter((node) => /Reference|LinkNode/.test(node.engine_type)).length,
    derived_nodes: nodes.filter((node) => node.engine_type.includes("Derived")).length,
    nesting_depth: Math.max(nodes.length ? 1 : 0, ...bodies.flatMap((body) => body.submodels.map((submodel) => submodel.depth + 1))) }
}

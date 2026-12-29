import { randomUUID } from "node:crypto"
import { storagePath } from "./package-folder.mjs"
import {
  MAX_INSPECT_BYTES, MAX_INSPECT_DEPTH, MAX_INSPECT_LINKS, MAX_INSPECT_NODES, MAX_INSPECT_EXPRESSION_CHARS, MAX_INSPECT_SCRIPT_CHARS,
  normalizeInspectPath, normalizePackageInspection, redactInspectUrl,
} from "./package-inspect-normalize.mjs"

export {
  MAX_INSPECT_BYTES, MAX_INSPECT_DEPTH, MAX_INSPECT_LINKS, MAX_INSPECT_NODES, MAX_INSPECT_EXPRESSION_CHARS, MAX_INSPECT_SCRIPT_CHARS,
  normalizePackageInspection, redactInspectUrl,
}

const failed = "LOGINOM_PACKAGE_INSPECT_FAILED"
const missing = "LOGINOM_PACKAGE_NOT_FOUND"
const denied = "LOGINOM_PACKAGE_ACCESS_DENIED"
const timedOut = "LOGINOM_PACKAGE_INSPECT_TIMEOUT"
const cleanupFailed = "LOGINOM_RUNTIME_CLEANUP_FAILED"
const controlKey = "loginom.package-inspection"

// Playwright serializes the callback without its Node scope. Bind only static source here.
const inspectBrowser = new Function("input", `return (${readBrowserInspection})(input, (${redactInspectUrl}))`)

export async function inspectStoredPackage(page, { path, origin, username, signal, deadline = Date.now() + 120_000 }) {
  signal?.throwIfAborted()
  if (Date.now() >= deadline) throw Error(timedOut)
  const requestedPath = normalizeInspectPath(path)
  const nativePath = storagePath(requestedPath, username)
  if (!nativePath) throw Error(failed)
  const operation = randomUUID()
  const reading = page.evaluate(inspectBrowser, {
    path: nativePath, requestedPath, origin, username, deadline, failed, missing, denied, timedOut, cleanupFailed, controlKey, operation,
    maxBytes: MAX_INSPECT_BYTES, maxDepth: MAX_INSPECT_DEPTH, maxLinks: MAX_INSPECT_LINKS, maxNodes: MAX_INSPECT_NODES,
    maxScriptChars: MAX_INSPECT_SCRIPT_CHARS, maxExpressionChars: MAX_INSPECT_EXPRESSION_CHARS,
  })
  const cancel = () => {
    void page.evaluate(({ controlKey, operation }) => {
      const active = globalThis[Symbol.for(controlKey)]
      if (active?.operation === operation) active.cancelled = true
    }, { controlKey, operation }).catch(() => undefined)
  }
  signal?.addEventListener("abort", cancel, { once: true })
  if (signal?.aborted) cancel()
  try {
    const result = await reading.catch(() => { throw Error(cleanupFailed) })
    if (result?.error === cleanupFailed) throw Error(cleanupFailed)
    // Do not start logout while the native open or its cleanup is still settling.
    signal?.throwIfAborted()
    if (result?.error === timedOut || Date.now() >= deadline) throw Error(timedOut)
    if (!result?.inspection) throw Error([missing, denied].includes(result?.error) ? result.error : failed)
    return normalizePackageInspection(result.inspection)
  } finally { signal?.removeEventListener("abort", cancel) }
}

async function readBrowserInspection(input, redact) {
  const { path, requestedPath, origin, username, deadline, failed, missing, denied, timedOut, cleanupFailed, maxBytes, maxDepth, maxLinks, maxNodes,
    maxScriptChars, maxExpressionChars } = input
  const bg = globalThis.bg
  if (!bg?.IBGExportTextFile || !bg.IBGModelGenericComponentEngine) return { error: failed }
  const app = bg?.app
  const form = app?.Application?.FInstance?.FMainForm
  const map = form?.FMapTree
  const connection = map?.FServerConnection
  const session = connection?.Session
  const controlSymbol = Symbol.for(input.controlKey)
  if (globalThis[controlSymbol]) return { error: failed }
  const control = { operation: input.operation, cancelled: false }
  globalThis[controlSymbol] = control
  const ownsWorkspace = () => location.origin === origin && !!session
    && globalThis.bg?.app === app && app.Version === "7.4.2" && app.Application.FInstance.FMainForm === form
    && form.FReconnecting === false && form.FMapTree === map && map.FServerConnection === connection
    && connection.Connected === true && connection.UserName === username && connection.Session === session
    && map.PackageNodes?.Count === 0
  const check = () => {
    if (Date.now() >= deadline) throw Error(timedOut)
    if (control.cancelled || !ownsWorkspace()) throw Error(failed)
  }

  const proxies = new Set()
  // What Loginom refused to give about the node being read: a missing setting must not look like an unset one.
  const unread = new Set()
  const own = (value) => {
    if (value && typeof value.dispose === "function") proxies.add(value)
    if (Array.isArray(value)) for (const item of value) {
      if (item && typeof item.dispose === "function") proxies.add(item)
    }
    return value
  }
  const invoke = async (object, method, optional = false, args = []) => {
    check()
    try {
      if (optional && typeof object?.[method] !== "function") return undefined
      return own(await object[method](...args))
    } catch (error) {
      if (!optional) throw error
      if (/^get_/.test(method)) unread.add(method[4].toLowerCase() + method.slice(5))
    } finally { check() }
  }
  const together = async (reads) => {
    // Even a failed parallel read must settle before releasing the proxies it can acquire.
    const settled = await Promise.allSettled(reads)
    return settled.map(result => {
      if (result.status === "rejected") throw result.reason
      return result.value
    })
  }
  // Every native read is a server round trip, so its latency, not local CPU, bounds the inspection time.
  // Read independent entries in bounded batches and keep their original order.
  const batchSize = 16
  const inOrder = async (entries, read) => {
    const results = []
    for (let start = 0; start < entries.length; start += batchSize)
      results.push(...await together(entries.slice(start, start + batchSize).map(read)))
    return results
  }
  let truncated = false
  let nodeCount = 0
  let linkCount = 0
  let detailBytes = 0
  let portBytes = 0
  const exportsPresent = []
  const workflowAncestors = new Set()
  const encoder = new TextEncoder()
  const text = (value, limit = 512) => {
    if (typeof value !== "string") return ""
    const safe = redact(value)
    if (safe.length > limit) truncated = true
    return safe.slice(0, limit)
  }
  const scalar = (value) => {
    if (typeof value === "string") return text(value)
    if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value
    // The wall clock Loginom shows: a UTC instant would read as another hour or day. The value may come from another realm.
    if (Object.prototype.toString.call(value) === "[object Date]" && Number.isFinite(value.getTime())) {
      const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString()
      return local.slice(0, -1).replace("T", " ").replace(/\.000$/, "")
    }
  }
  const metadata = (value) => typeof value === "string" ? text(value) : undefined
  const id = (value) => {
    if (typeof value !== "string" || !value || value.length > 128) throw Error(failed)
    return value
  }
  const guidOf = async (object) => id(await invoke(object, "get_Guid"))

  const exportInterfaces = [
    "IBGExportTextFile", "IBGExportExcelFile", "IBGDBExport", "IBGKafkaExport", "IBGExportXML", "IBGExportNative",
    "IBGExportFileModelComponentEngine", "IBGExportModelComponentEngine",
  ]
  const nestedInterfaces = ["IBGLoopComponent", "IBGModelGenericComponentEngine"]
  const interfaceNames = [
    ...exportInterfaces,
    "IBGImportTextFile", "IBGImportExcelFileEngine", "IBGImportFileModelComponentEngine", "IBGImportModelComponentEngine",
    "IBGFilterDataEngine", "IBGGroupDataEngine", "IBGCalcData", "IBGCalcVariables", "IBGJoinDataEngine",
    "IBGCustomUnionDataEngine", "IBGSortingEngine", "IBGReplaceColumns", "IBGReplaceVariables", "IBGDataRecoveryEngine",
    "IBGDateReformEngine", "IBGReformColumnsEngine", "IBGCrossTabEngine", "IBGColumnFlippingEngine", "IBGUngroupDataEngine",
    "IBGEnrichDataEngine", "IBGSamplingEngine", "IBGPartitionEngine", "IBGConditionComponentEngine",
    "IBGReferenceNodeComponentEngine", ...nestedInterfaces, "IBGModelVariablesComponent", "IBGDataToVariablesEngine",
    "IBGVariablesToDataEngine", "IBGJavaScriptEngine", "IBGPythonEngine", "IBGSQLScriptEngine", "IBGRESTClient",
  ]
  const conditionFields = ["Name", "DisplayName", "RowNumberer", "RelationType", "ConcatenationType", "CompareValue",
    "CompareValueLowerBound", "CompareValueUpperBound", "CompareValueListAsString", "CaseSensitive"]
  const columnFields = ["Name", "DisplayName", "UsageType", "DataType"]
  const sortFields = ["Name", "DisplayName", "SortDirection"]
  const expressionFields = ["Name", "DisplayName", "Expression", "DataType", "Intermediate"]
  const importFields = ["FileName", "CodePage", "Delimiter", "DelimiterChar", "RowsToSkip", "FirstLineAsTitle"]
  const unionFields = ["UsePrefixes", "ColumnNamePrefix", "JoinedCount"]
  // Loginom 7.4.2 JoinType codes, in the order of the Join wizard's list.
  const joinTypes = ["inner", "left", "right", "full", "difference"]
  // Settable engine properties that tune performance or repeat what a dedicated reader returns.
  const technicalProperties = new Set(["Index", "LinksBackwardCompatibility", "MaxThreadCount", "ParallelProcessing",
    "BufferWhole", "DimValuesCached", "CachingMethod", "StatRequestColName", "Code", "Script", "SQL"])

  async function values(object, fields, decode = scalar) {
    const fieldsRead = await together(fields.map(field => invoke(object, `get_${field}`, true)))
    return Object.fromEntries(fields.flatMap((field, index) => {
      const value = decode(fieldsRead[index])
      return value === undefined ? [] : [[field[0].toLowerCase() + field.slice(1), value]]
    }))
  }

  async function collectionCount(collection, optional = false) {
    if (!collection && optional) return 0
    const count = Array.isArray(collection) ? collection.length : await invoke(collection, "get_Count", optional)
    if (Number.isSafeInteger(count) && count >= 0) return count
    if (!optional) throw Error(failed)
  }

  async function each(collection, limit, visit, optional = false) {
    const count = await collectionCount(collection, optional)
    if (count > limit) truncated = true
    const total = Math.min(count ?? 0, limit)
    for (let start = 0; start < total; start += batchSize) {
      const indexes = Array.from({ length: Math.min(batchSize, total - start) }, (_, offset) => start + offset)
      const items = Array.isArray(collection) ? indexes.map(index => collection[index])
        : await together(indexes.map(index => invoke(collection, "getItem", optional, [index])))
      for (const item of items) {
        if (!item && optional) continue
        if (await visit(item) === false) {
          truncated = true
          return
        }
      }
    }
  }

  async function itemsOf(collection, limit, optional = false) {
    const items = []
    await each(collection, limit, async item => { items.push(item) }, optional)
    return items
  }

  async function settingRows(collection, fields, decode = scalar) {
    const rows = []
    if (collection && !Array.isArray(collection) && typeof collection.get_Count !== "function")
      collection = await invoke(collection, "get_Items", true) ?? collection
    const entry = scalar(collection)
    if (entry !== undefined && entry !== null) return [entry]
    if (collection && typeof collection.get_Count !== "function" && !Array.isArray(collection)) {
      const row = await values(collection, fields, decode)
      return Object.keys(row).length ? [row] : rows
    }
    return inOrder(await itemsOf(collection, 64, true), item => scalar(item) ?? values(item, fields, decode))
  }

  // The function mask of a measure is in an extension of its column. Loginom hands an extension out as IBGExtension,
  // which offers only QueryInterface.
  const aggregations = {
    IBGGroupDataEngine: ["IBGGroupDataColumnDefExtension", "GroupFunctions", "groupFunctions"],
    IBGCrossTabEngine: ["IBGCrossTabColumnDefExtension", "AggregationTypes", "aggregationTypes"],
  }

  async function measuredRows(collection, [kind, property, key]) {
    return inOrder(await itemsOf(collection, 64, true), async column => {
      const row = await values(column, columnFields)
      if (row.usageType !== 7) return row
      const extensions = await inOrder(await itemsOf(await invoke(column, "get_Extensions", true), 8, true),
        entry => invoke(entry, "QueryInterface", true, [bg[kind]]))
      return { ...row, [key]: scalar(await invoke(extensions.find(Boolean), `get_${property}`, true)) ?? null }
    })
  }

  function settableProperties(engine) {
    const methods = new Set()
    for (let level = engine; level && level !== Object.prototype; level = Object.getPrototypeOf(level))
      for (const name of Object.getOwnPropertyNames(level)) if (typeof engine[name] === "function") methods.add(name)
    return [...methods].flatMap(name => {
      const property = name.slice(4)
      return name.startsWith("get_") && !property.startsWith("_") && methods.has(`set_${property}`)
        && !technicalProperties.has(property) ? [property] : []
    }).sort().slice(0, 24)
  }

  async function settingsOf(matched) {
    const settings = {}
    const fileImport = matched.get("IBGImportTextFile") ?? matched.get("IBGImportFileModelComponentEngine")
    const fileExport = matched.get("IBGExportTextFile") ?? matched.get("IBGExportExcelFile")
      ?? matched.get("IBGExportFileModelComponentEngine")
    const union = matched.get("IBGCustomUnionDataEngine")
    const calculator = matched.get("IBGCalcData") ?? matched.get("IBGCalcVariables")
    const join = matched.get("IBGJoinDataEngine")
    const enrich = matched.get("IBGEnrichDataEngine")
    const code = matched.get("IBGJavaScriptEngine") ?? matched.get("IBGPythonEngine") ?? matched.get("IBGSQLScriptEngine")
    const expression = value => typeof value === "string" ? text(value, maxExpressionChars) : scalar(value)
    const rowsOf = async (read, fields, decode, present = Boolean) => {
      const collection = await read
      return present(collection) ? { rows: await settingRows(collection, fields, decode) } : undefined
    }
    const readJoin = async () => {
      const [type, flags, links] = await together([invoke(join, "get_JoinType", true),
        values(join, ["CaseSensitive", "IncludeJoinedKeyFields"]), invoke(join, "get_Links", true)])
      const keys = links ? await inOrder(await itemsOf(links, 64, true), async link => {
        const [left, right] = await together([invoke(link, "get_Left", true), invoke(link, "get_Right", true)])
        const [leftName, rightName] = await together([invoke(left, "get_Name", true), invoke(right, "get_Name", true)])
        return { left: scalar(leftName) ?? null, right: scalar(rightName) ?? null }
      }) : undefined
      return { type, flags, keys }
    }
    // A link of Enrich is one main field with a place for each input: 0 is the main table, the lookups follow. A place
    // without a name is no key of that lookup.
    const readEnrich = async () => {
      const keys = await inOrder(await itemsOf(await invoke(enrich, "get_Links"), 64), async link => {
        const ports = Array.from({ length: await invoke(link, "get_TableCount") }, (_, port) => port)
        const [main, ...lookups] = await inOrder(ports, async port => scalar(await invoke(await invoke(link, "Links", false, [port]), "get_Name")))
        return lookups.flatMap((lookup, index) => lookup ? [{ port: index + 1, main, lookup }] : [])
      })
      return keys.flat().sort((a, b) => a.port - b.port)
    }
    const readScript = async () => {
      for (const getter of ["get_Script", "get_Code", "get_SQL"]) {
        const script = await invoke(code, getter, true)
        if (typeof script === "string") return script
      }
    }
    // Any engine kind: its fields with their roles, then its settable scalar properties.
    const measured = Object.keys(aggregations).find(name => matched.has(name))
    const readColumns = async () => {
      for (const engine of matched.values()) {
        const columns = await invoke(engine, "get_ColumnDefs", true)
        if (columns) return { rows: measured ? await measuredRows(columns, aggregations[measured])
          : await settingRows(columns, columnFields) }
      }
    }
    const properties = [...matched.values()].flatMap(engine => settableProperties(engine).map(property => ({ engine, property })))
    const [imported, exported, filter, unionValues, sorting, expressions, joined, enrichKeys, script, columns, propertyValues] = await together([
      fileImport ? values(fileImport, importFields) : undefined,
      fileExport ? values(fileExport, ["FileName"]) : undefined,
      rowsOf(invoke(matched.get("IBGFilterDataEngine"), "get_Filter", true), conditionFields),
      union ? values(union, unionFields) : undefined,
      rowsOf(invoke(matched.get("IBGSortingEngine"), "get_SortingColumns", true), sortFields),
      calculator ? rowsOf((async () => await invoke(calculator, "get_ExprColumns", true)
        ?? await invoke(calculator, "get_Expressions", true) ?? await invoke(calculator, "get_Items", true))(), expressionFields, expression,
        value => value != null)
        : undefined,
      join ? readJoin() : undefined,
      enrich ? readEnrich().catch(() => { unread.add("keys") }) : undefined,
      code ? readScript() : undefined,
      readColumns(),
      inOrder(properties, ({ engine, property }) => invoke(engine, `get_${property}`, true)),
    ])
    if (imported) Object.assign(settings, imported)
    if (exported) Object.assign(settings, exported)
    if (filter) settings.conditions = filter.rows
    if (unionValues) Object.assign(settings, unionValues)
    if (sorting) settings.sortingColumns = sorting.rows
    if (expressions) settings.expressions = expressions.rows
    if (joined) {
      settings.joinType = joinTypes[joined.type] ?? scalar(joined.type) ?? null
      Object.assign(settings, joined.flags)
      if (joined.keys) settings.keys = joined.keys
    }
    if (enrichKeys) settings.keys = enrichKeys
    if (script !== undefined) {
      settings.scriptLength = script.length
      settings.script = text(script, maxScriptChars)
    }
    if (columns) settings.columns = columns.rows
    properties.forEach(({ property }, index) => {
      const key = property[0].toLowerCase() + property.slice(1)
      if (key in settings) return
      const value = scalar(propertyValues[index])
      if (value !== undefined) settings[key] = value
    })
    return settings
  }

  async function portsOf(node, suffix) {
    const ports = []
    await each(await invoke(node, `get_${suffix}Ports`, true), 64, async port => {
      if (portBytes >= maxBytes) return false
      const fields = await values(port, ["Guid", "Name", "DisplayName"], metadata)
      const entry = { guid: fields.guid ?? "", name: fields.name ?? "", displayName: fields.displayName ?? "" }
      portBytes += encoder.encode(JSON.stringify(entry)).length
      ports.push(entry)
    }, true)
    return ports
  }

  async function workflowOf(workflow, depth, module, project) {
    const flow = { nodes: [], serviceNodes: [], links: [], serviceLinks: [] }
    if (workflowAncestors.has(workflow)) {
      truncated = true
      return flow
    }
    const visitNodes = async (kind, service) => {
      const collection = await invoke(workflow, `get_${kind}`)
      await each(collection, Infinity, async node => {
        const include = project && nodeCount < maxNodes
        if (include) nodeCount++
        if (!include) truncated = true
        const component = await invoke(node, "get_Component", service)
        const engine = await invoke(component, "get_Engine", service || !component)
        // Beyond the graph limits, still discover exports before producing a result.
        const interfaces = include ? interfaceNames : [...exportInterfaces, ...nestedInterfaces]
        const candidates = interfaces.filter(name => bg[name] && engine)
        // Loginom returns null for an unsupported interface. A rejected probe leaves export presence unknown.
        const matches = await together(candidates.map(name => invoke(engine, "QueryInterface", false, [bg[name]])))
        const matched = new Map(candidates.flatMap((name, index) => matches[index] ? [[name, matches[index]]] : []))
        const engineInterfaces = [...matched.keys()]
        const engineKind = engineInterfaces[0] ?? "unknown"
        const isExport = exportInterfaces.some(name => matched.has(name))
        if (include || isExport) {
          const [guid, identity] = await together([guidOf(node), values(node, ["Name", "DisplayName"], metadata)])
          const name = identity.name ?? ""
          const label = identity.displayName || name
          if (isExport) exportsPresent.push({ label, guid, module, engineKind })
          if (include) {
            // Port reads alone change portBytes, so service ports still follow the data ports.
            const readDetail = detailBytes < maxBytes
            unread.clear()
            const [inputPorts, outputPorts, description, settings] = await together([
              portsOf(node, "Input"), portsOf(node, "Output"),
              readDetail ? invoke(node, "get_Description", true) : undefined, readDetail ? settingsOf(matched) : undefined,
            ])
            if (readDetail && unread.size) settings.unread = [...unread].sort()
            const detail = readDetail ? { description: text(description), settings } : { description: "", settings: {} }
            if (detailBytes < maxBytes) {
              detailBytes += encoder.encode(JSON.stringify(detail)).length
              if (detailBytes >= maxBytes) truncated = true
            }
            const entry = { guid, name, label, engineKind, inputPorts, outputPorts, ...detail }
            if (service) flow.serviceNodes.push(entry)
            else {
              const [serviceInputPorts, serviceOutputPorts] = await together([
                portsOf(node, "ServiceInput"), portsOf(node, "ServiceOutput"),
              ])
              flow.nodes.push({ ...entry, engineInterfaces, isExport, serviceInputPorts, serviceOutputPorts })
            }
          }
        }
        const generic = matched.get("IBGModelGenericComponentEngine")
        const modelHost = generic ?? matched.get("IBGLoopComponent")
        if (!modelHost) return
        const model = await invoke(modelHost, "get_Model", !generic)
        if (generic && !model) throw Error(failed)
        if (!model) return
        const nested = await invoke(model, "get_WorkFlow")
        const includeNested = include && !service && depth < maxDepth
        if (!includeNested) truncated = true
        const submodel = await workflowOf(nested, depth + 1, module, includeNested)
        if (includeNested) flow.nodes.at(-1).submodel = submodel
      })
    }

    async function readLinks(kind) {
      const links = await itemsOf(await invoke(workflow, `get_${kind}`), maxLinks - linkCount)
      linkCount += links.length
      return inOrder(links, async link => {
        const endpoint = async (side) => {
          const port = await invoke(link, `get_${side}Port`)
          const ports = await invoke(port, "get_Parent")
          const node = await invoke(ports, "get_ParentNode")
          return together([guidOf(node), guidOf(port)])
        }
        const [[sourceNodeGuid, sourcePortGuid], [targetNodeGuid, targetPortGuid]] = await together([
          endpoint("Source"), endpoint("Target"),
        ])
        return { sourceNodeGuid, sourcePortGuid, targetNodeGuid, targetPortGuid }
      })
    }

    workflowAncestors.add(workflow)
    try {
      await visitNodes("Nodes", false)
      await visitNodes("ServiceNodes", true)
      if (project) {
        flow.links = await readLinks("Links")
        flow.serviceLinks = await readLinks("ServiceLinks")
      }
      return flow
    } finally {
      workflowAncestors.delete(workflow)
    }
  }

  const refusesAccess = (error) => typeof bg.EPrivilege === "function" && error instanceof bg.EPrivilege
    || /^System error, \(OS Code 13\):/.test(String(error?.message ?? error?._message ?? ""))
  // Why the package did not open. The native text can name the server or the account, so only a code leaves the page.
  const unopened = async (error) => {
    if (refusesAccess(error)) return denied
    try {
      check()
      const exists = await (await session.get_FileStorage()).FileExists(path)
      check()
      return exists === false ? missing : failed
    } catch (error) { return error?.message === timedOut ? timedOut : refusesAccess(error) ? denied : failed }
  }

  let pkg, result
  try {
    check()
    pkg = await session.OpenPackage(path, true, false)
    check()
    if (!pkg) throw Error(failed)
    const isModified = await invoke(session, "IsPackageModified", false, [pkg])
    if (typeof isModified !== "boolean") throw Error(failed)
    const name = text(await invoke(pkg, "get_DisplayName", true))
      || text(await invoke(pkg, "get_Name", true)) || path.split("/").at(-1)
    const modules = []
    await each(await invoke(pkg, "get_ModelUnits"), Infinity, async item => {
      const project = modules.length < maxNodes
      if (!project) truncated = true
      const fields = await values(item, ["Name", "DisplayName"], metadata)
      const name = fields.name ?? ""
      const label = fields.displayName || name
      const unit = await invoke(item, "get_ModelUnit")
      const workflow = await workflowOf(await invoke(unit, "get_WorkFlow"), 0, label, project)
      if (project) modules.push({ id: await guidOf(item), name, label, workflow })
    })
    check()
    result = { inspection: { version: app.Version ?? null, path: requestedPath, name, isModified, truncated, exportsPresent, modules } }
  } catch (error) {
    result = { error: error?.message === timedOut ? timedOut : pkg ? failed : await unopened(error) }
  } finally {
    let cleaned = true
    for (const proxy of [...proxies].reverse()) {
      if (proxy === pkg) continue
      try { if (await proxy.dispose() === false) cleaned = false }
      catch { cleaned = false }
    }
    if (pkg) {
      try { if (await session.ClosePackage(new Ref(pkg)) === false) cleaned = false }
      catch { cleaned = false }
      try { if (typeof pkg.dispose === "function" && await pkg.dispose() === false) cleaned = false }
      catch { cleaned = false }
    }
    if (globalThis[controlSymbol] === control) delete globalThis[controlSymbol]
    if (!cleaned) result = { error: cleanupFailed }
  }
  return result
}

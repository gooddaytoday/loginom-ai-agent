import assert from "node:assert/strict"
import test from "node:test"
import { createContext, runInContext } from "node:vm"
import {
  inspectStoredPackage,
  MAX_INSPECT_BYTES,
  MAX_INSPECT_DEPTH,
  MAX_INSPECT_LINKS,
  MAX_INSPECT_NODES,
  MAX_INSPECT_SCRIPT_CHARS,
  normalizePackageInspection,
  redactInspectUrl,
} from "../src/package-inspect.mjs"
import { CROSSTABLE_FUNCTIONS } from "../client/lib/crosstable-parameters.mjs"
import { GROUPING_FUNCTIONS } from "../client/lib/grouping-parameters.mjs"

const origin = "https://loginom.test"
const path = "/fixture/Stored.lgp"
const username = "fixture"
const options = () => ({ path, origin, username, deadline: Date.now() + 30_000 })
const guid = (index) => `c0ffee00-0000-4000-8000-${index.toString(16).padStart(12, "0")}`

function workflow(fields = {}) {
  return { nodes: [], serviceNodes: [], links: [], serviceLinks: [], ...fields }
}

function node(index, fields = {}) {
  return {
    guid: guid(index),
    name: "ReadOrders",
    label: "Read orders",
    description: "",
    engineKind: "IBGImportTextFile",
    engineInterfaces: ["IBGImportTextFile"],
    isExport: false,
    inputPorts: [],
    outputPorts: [],
    serviceInputPorts: [],
    serviceOutputPorts: [],
    settings: {},
    ...fields,
  }
}

function link(source, target) {
  return {
    sourceNodeGuid: guid(source),
    sourcePortGuid: guid(101),
    targetNodeGuid: guid(target),
    targetPortGuid: guid(102),
  }
}

function inspection(workflows, fields = {}) {
  return {
    version: "7.4.2",
    path,
    name: "Stored",
    isModified: false,
    truncated: false,
    exportsPresent: [],
    modules: workflows.map((item, index) => ({ id: guid(1000 + index), name: `Orders${index}`, label: "Orders", workflow: item })),
    ...fields,
  }
}

test("redacts authority, query and fragment while keeping ordinary paths and unambiguous sources", () => {
  assert.equal(redactInspectUrl("https://reader:password@loginom.test/data.csv?token=secret#secret"), `${origin}/data.csv`)
  assert.equal(
    redactInspectUrl("/fixture/orders.csv|http://user:secret@source.test/a.csv|https://second.test/b.csv"),
    "/fixture/orders.csv|http://source.test/a.csv|https://second.test/b.csv",
  )
  assert.equal(redactInspectUrl("https://reader:pass|word@source.test/a.csv"), "[URL omitted]")
  assert.equal(redactInspectUrl("https://source.test/a.csv?token=prefix|suffix"), "https://source.test/a.csv")
  assert.doesNotMatch(redactInspectUrl("fetch('https://reader:pass|word@source.test/a.csv')"), /reader|pass|word@/)
  assert.doesNotMatch(redactInspectUrl("fetch('https://source.test/a.csv?token=prefix|suffix')"), /token|prefix|suffix/)
  assert.equal(redactInspectUrl("fetch('https://source.test/data?token=part two')"), "fetch('https://source.test/data')")
  assert.equal(redactInspectUrl("C:\\data\\orders.csv"), "C:\\data\\orders.csv")
})

test("validates inspection shape, redacts the payload and computes recursive graph statistics", () => {
  const nested = node(4, { name: "", label: "Узел 2" })
  const source = node(1, { name: "", label: "CSV продаж", settings: { fileName: "https://user:secret@source.test/orders.csv?token=secret" } })
  const submodel = node(2, { name: "ResolveOrders", label: "Расчёт заказов", submodel: workflow({ nodes: [nested] }) })
  const service = {
    guid: guid(3), name: "ServiceInput", label: "Service input", description: "",
    engineKind: "", inputPorts: [], outputPorts: [], settings: {},
  }
  const raw = inspection([workflow({
    nodes: [source, submodel], serviceNodes: [service], links: [link(1, 2)], serviceLinks: [link(3, 2)],
  })], { path: "\\fixture\\Stored.lgp", stats: { nodeCount: 999 } })

  const result = normalizePackageInspection(raw)

  assert.equal(result.modules[0].workflow.nodes[0].settings.fileName, "https://source.test/orders.csv")
  assert.equal(result.path, path)
  assert.match(source.settings.fileName, /token=secret/)
  assert.deepEqual(result.stats, {
    moduleCount: 1,
    nodeCount: 3,
    submodelCount: 1,
    linkCount: 2,
    disconnectedNodeGuids: [guid(4)],
    genericNamedNodeGuids: [guid(4)],
  })
  assert.equal(result.truncated, false)
  assert.throws(() => normalizePackageInspection({ ...raw, isModified: "false" }))
  assert.throws(() => normalizePackageInspection(inspection([workflow({ nodes: [null] })])))
})

test("a node whose settings did not fit is not offered for a name that nothing would prove", () => {
  const settings = { script: "я".repeat(MAX_INSPECT_SCRIPT_CHARS) }
  const nodes = Array.from({ length: 20 }, (_, index) => node(index + 1, { label: `Фильтр ${index + 1}`, settings }))
  const result = normalizePackageInspection(inspection([workflow({ nodes: [...nodes, node(30, { label: "Подмодель" })] })]))
  const kept = result.modules[0].workflow.nodes.filter((item) => Object.keys(item.settings).length)
  assert.equal(result.truncated, true)
  assert.ok(kept.length > 0 && kept.length < 20)
  // A submodel has no settings of its own: its name comes from what is inside.
  assert.deepEqual(result.stats.genericNamedNodeGuids, [...kept.map((item) => item.guid), guid(30)])
})

test("finds the captions that Loginom gives a node itself, and leaves the ones a person gave", () => {
  const generic = (...labels) => {
    const nodes = labels.map((label, index) => node(index + 1, { label }))
    const found = normalizePackageInspection(inspection([workflow({ nodes })])).stats.genericNamedNodeGuids
    return nodes.filter((item) => found.includes(item.guid)).map((item) => item.label)
  }
  const standard = [
    "Узел14", "Фильтр 1", "Калькулятор 2", "Фильтр строк", "Слияние", "Параметры полей", "Параметры  полей 3", "Кросс-таблица",
    "Калькулятор (переменные)", "Свёртка столбцов", "Свертка столбцов", "Excel файл (Импорт)", "База данных (Импорт) 2",
    "JavaScript", "Python 2", "REST-запрос",
  ]
  assert.deepEqual(generic(...standard), standard)
  assert.deepEqual(generic(
    "Фильтр по дате", "Слияние с городами", "Выручка по филиалам", "Группировка 2025 года", "Замена поставщика",
    // A year is what a person adds.
    "Фильтр 2024", "Группировка 2025", "Excel файл 1998",
    // Nodes that Dock cannot rename: an offer to name them would never be finished.
    "Переменные сценария", "Выходной узел подмодели", "Выполнение программы", "Узел-ссылка", "ARIMAX",
  ), [])
})

test("enriches verified Loginom 7.4.2 enum codes with human-readable labels", () => {
  const filter = node(1, {
    label: "Фильтр по дате",
    settings: {
      conditions: [
        { name: "Data", relationType: 3, concatenationType: 0, compareValue: "2026-01-01" },
        { name: "Data", relationType: 1, concatenationType: 1, compareValue: "2026-10-31" },
      ],
    },
  })
  const group = node(2, {
    label: "Выручка по городам",
    settings: {
      columns: [
        { name: "Gorod", usageType: 6, dataType: 5 },
        { name: "Vyruchka", usageType: 7, dataType: 4 },
      ],
      sortingColumns: [{ name: "Vyruchka", sortDirection: 1 }],
    },
  })
  const result = normalizePackageInspection(inspection([workflow({ nodes: [filter, group] })]))
  assert.equal(result.modules[0].workflow.nodes[0].settings.conditions[0].relationLabel, ">=")
  assert.equal(result.modules[0].workflow.nodes[0].settings.conditions[0].concatenationLabel, "AND")
  assert.equal(result.modules[0].workflow.nodes[0].settings.conditions[1].relationLabel, "<=")
  assert.equal(result.modules[0].workflow.nodes[0].settings.conditions[1].concatenationLabel, "OR")
  assert.equal(result.modules[0].workflow.nodes[1].settings.columns[0].usageLabel, "group")
  assert.equal(result.modules[0].workflow.nodes[1].settings.columns[0].dataTypeLabel, "string")
  assert.equal(result.modules[0].workflow.nodes[1].settings.columns[1].usageLabel, "measure")
  assert.equal(result.modules[0].workflow.nodes[1].settings.columns[1].dataTypeLabel, "integer")
  assert.equal(result.modules[0].workflow.nodes[1].settings.sortingColumns[0].sortDirectionLabel, "DESC")
})

test("fits the UTF-8 byte budget while retaining graph identity and export evidence", () => {
  const details = "Описание строки\n".repeat(320)
  const nodes = Array.from({ length: MAX_INSPECT_NODES }, (_, index) => node(index + 1, {
    description: details,
    settings: { scriptLength: 10_000, script: details, compareValue: details },
  }))
  const exportNode = { label: "Publish orders", guid: guid(MAX_INSPECT_NODES), module: "Orders", engineKind: "IBGExportTextFile" }
  const raw = inspection([workflow({ nodes })], { exportsPresent: [exportNode] })
  assert.ok(Buffer.byteLength(JSON.stringify(raw)) > MAX_INSPECT_BYTES)

  const result = normalizePackageInspection(raw)

  assert.equal(result.truncated, true)
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= MAX_INSPECT_BYTES)
  assert.deepEqual(result.exportsPresent, [exportNode])
  assert.deepEqual(result.modules[0].workflow.nodes.map((entry) => entry.guid), nodes.map((entry) => entry.guid))
  assert.ok(result.modules[0].workflow.nodes.some((entry) => entry.description === ""))
  assert.ok(result.modules[0].workflow.nodes.some((entry) => Object.keys(entry.settings).length === 0))
})

class EPrivilege extends Error {}

function nativeFixture({ modified = false, connected = true, account = username, count = 0, pageOrigin = origin, closeError = false, disposeError, scan, beforeOpen, storage, unopened, probeError, missingInterface, latency = 0 } = {}) {
  const events = []
  const acquisitions = []
  const modifiedReads = []
  const interfaces = {
    IBGImportTextFile: Symbol("IBGImportTextFile"),
    IBGImportFileModelComponentEngine: Symbol("IBGImportFileModelComponentEngine"),
    IBGModelGenericComponentEngine: Symbol("IBGModelGenericComponentEngine"),
    IBGExportTextFile: Symbol("IBGExportTextFile"),
    IBGFilterDataEngine: Symbol("IBGFilterDataEngine"),
    IBGSortingEngine: Symbol("IBGSortingEngine"),
    IBGJavaScriptEngine: Symbol("IBGJavaScriptEngine"),
    IBGJoinDataEngine: Symbol("IBGJoinDataEngine"),
    IBGCustomUnionDataEngine: Symbol("IBGCustomUnionDataEngine"),
    IBGEnrichDataEngine: Symbol("IBGEnrichDataEngine"),
    IBGCalcData: Symbol("IBGCalcData"),
    IBGDataRecoveryEngine: Symbol("IBGDataRecoveryEngine"),
    IBGGroupDataEngine: Symbol("IBGGroupDataEngine"),
    IBGGroupDataColumnDefExtension: Symbol("IBGGroupDataColumnDefExtension"),
    IBGCrossTabEngine: Symbol("IBGCrossTabEngine"),
    IBGCrossTabColumnDefExtension: Symbol("IBGCrossTabColumnDefExtension"),
  }
  if (missingInterface) delete interfaces[missingInterface]
  // A fixed delay per native call stands in for the server round trip of the web client.
  const delayed = (methods) => latency ? Object.fromEntries(Object.entries(methods).map(([key, value]) => [key,
    typeof value === "function" ? async (...args) => { await new Promise(resolve => setTimeout(resolve, latency)); return value(...args) } : value]))
    : methods
  const proxy = (label, methods) => {
    acquisitions.push(label)
    return {
      ...delayed(methods),
      async dispose() {
        events.push(`dispose ${label}`)
        if (label === disposeError) throw Error("Could not dispose")
      },
    }
  }
  const collection = (label, entries) => proxy(label, {
    get_Count: async () => entries.length,
    getItem: async (index) => entries[index](),
  })
  const named = (index, name, label = name) => ({
    get_Guid: async () => guid(index), get_Name: async () => name, get_DisplayName: async () => label,
  })
  const port = (label, id, parent) => proxy(label, {
    ...named(id, label),
    get_Parent: async () => proxy(`${label} port list`, {
      get_ParentNode: async () => proxy(`${label} owner`, { get_Guid: async () => guid(parent) }),
    }),
  })
  const edge = (label, source, target) => () => proxy(label, {
    get_SourcePort: async () => port(`${label} source`, 101, source),
    get_TargetPort: async () => port(`${label} target`, 102, target),
  })
  const component = (index, name, label, engines, ports = {}) => () => proxy(name, {
    ...named(index, name, label),
    ...ports,
    get_Description: async () => `Description for ${label}`,
    get_Component: async () => proxy(`${name} component`, {
      get_Engine: async () => proxy(`${name} engine`, {
        async QueryInterface(iid) {
          if (iid === interfaces[probeError]) throw Error("Native probe failed")
          const match = Object.entries(engines).find(([key]) => interfaces[key] === iid)
          if (!match) return null
          return proxy(`${name} ${match[0]}`, match[1])
        },
      }),
    }),
  })
  const flow = (label, entries, links = [], serviceNodes = [], serviceLinks = []) => proxy(label, {
    get_Nodes: async () => collection(`${label} nodes`, entries),
    get_ServiceNodes: async () => collection(`${label} service nodes`, serviceNodes),
    get_Links: async () => collection(`${label} links`, links),
    get_ServiceLinks: async () => collection(`${label} service links`, serviceLinks),
  })
  const storedExport = component(3, "PublishOrders", "Publish orders", {
    IBGExportTextFile: { get_FileName: async () => "https://writer:password@store.test/out.csv?key=secret" },
  })
  const group = component(2, "ResolveOrders", "Resolve orders", {
    IBGModelGenericComponentEngine: {
      get_Model: async () => proxy("work unit", { get_WorkFlow: async () => flow("publish workflow", [storedExport]) }),
    },
  })
  const importNode = component(1, "ReadOrders", "Read orders", {
    IBGImportTextFile: {
      get_FileName: async () => "https://reader:pass@source.test/orders.csv#secret",
      get_CodePage: async () => { throw Error("Property unavailable") },
      get_Delimiter: async () => ",",
      get_RowsToSkip: async () => 2,
      get_FirstLineAsTitle: async () => true,
    },
  }, {
    get_OutputPorts: async () => collection("ReadOrders outputs", [() => port("Orders", 101, 1)]),
    get_ServiceOutputPorts: async () => collection("ReadOrders service outputs", [() => port("Control", 103, 1)]),
  })
  const mainFlow = () => flow("main workflow", [importNode, group], [edge("data link", 1, 2)], [
    component(4, "ServiceInput", "Service input", {}),
  ], [edge("service link", 4, 2)])
  const module = (index, getFlow = mainFlow) => () => proxy(`module ${index}`, {
    ...named(1000 + index, `Orders${index}`, "Orders"),
    get_ModelUnit: async () => proxy(`unit ${index}`, { get_WorkFlow: async () => getFlow() }),
  })
  const pkg = {
    get_DisplayName: async () => "Stored",
    get_ModelUnits: async () => collection("units", scan
      ? scan({ component, flow, edge, module, proxy, collection, storedExport, interfaces })
      : [module(0)]),
    dispose: async () => { events.push("dispose package") },
  }
  class Ref {
    constructor(value) { this.value = value }
  }
  const session = {
    async get_FileStorage() { return storage },
    async OpenPackage(...args) {
      events.push(args)
      await beforeOpen?.()
      return unopened ? null : pkg
    },
    async IsPackageModified(opened) {
      assert.equal(opened, pkg)
      modifiedReads.push(opened)
      return modified
    },
    async ClosePackage(ref) {
      assert.ok(ref instanceof Ref)
      assert.equal(ref.value, pkg)
      events.push("close package")
      if (closeError) throw Error("Could not close")
    },
  }
  const context = createContext({
    bg: { ...interfaces, EPrivilege, app: { Version: "7.4.2", Application: { FInstance: { FMainForm: {
      FReconnecting: false,
      FMapTree: { FServerConnection: { Connected: connected, UserName: account, Session: session }, PackageNodes: { Count: count } },
    } } } } },
    location: { origin: pageOrigin, pathname: "/app/" },
    Ref,
    URL,
    TextEncoder,
  })
  const page = {
    async evaluate(callback, input) {
      const result = typeof callback === "string"
        ? await runInContext(callback, context)
        : await runInContext(`(${callback})`, context)(structuredClone(input))
      return structuredClone(result)
    },
  }
  return { page, events, acquisitions, modifiedReads }
}

test("evaluates native Loginom inspection in an isolated realm and closes the read-only package after reverse disposal", async () => {
  const fixture = nativeFixture()

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(fixture.events, [[path, true, false], ...fixture.acquisitions.toReversed().map((label) => `dispose ${label}`),
    "close package", "dispose package"])
  assert.ok(fixture.acquisitions.includes("ReadOrders IBGImportTextFile"))
  assert.equal(result.path, path)
  assert.equal(result.name, "Stored")
  assert.equal(result.version, "7.4.2")
  assert.equal(result.isModified, false)
  assert.equal(result.truncated, false)
  const main = result.modules[0].workflow
  assert.deepEqual(main.links, [link(1, 2)])
  assert.deepEqual(main.serviceLinks, [link(4, 2)])
  assert.deepEqual(main.serviceNodes.map(({ guid, label }) => ({ guid, label })), [{ guid: guid(4), label: "Service input" }])
  assert.deepEqual(main.nodes[0].outputPorts, [{ guid: guid(101), name: "Orders", displayName: "Orders" }])
  assert.deepEqual(main.nodes[0].serviceOutputPorts, [{ guid: guid(103), name: "Control", displayName: "Control" }])
  assert.deepEqual(main.nodes[0].settings, {
    fileName: "https://source.test/orders.csv", delimiter: ",", rowsToSkip: 2, firstLineAsTitle: true, unread: ["codePage"],
  })
  assert.equal(main.nodes[1].submodel.nodes[0].isExport, true)
  assert.equal(main.nodes[1].submodel.nodes[0].settings.fileName, "https://store.test/out.csv")
  assert.deepEqual(result.exportsPresent, [{ label: "Publish orders", guid: guid(3), module: "Orders", engineKind: "IBGExportTextFile" }])
})

test("reads bounded native setting records independently of missing optional properties", async () => {
  const script = "source text\n".repeat(100)
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy }) => {
    const items = (name, getters) => proxy(name, { get_Count: async () => 1, getItem: async () => proxy(`${name} row`, getters) })
    const filter = component(1, "FilterOrders", "Filter orders", {
      IBGFilterDataEngine: { get_Filter: async () => items("filter", {
        get_Name: async () => "total", get_DisplayName: async () => "Total", get_RelationType: async () => 3,
        get_CompareValue: async () => 100, get_CaseSensitive: async () => false,
      }) },
    })
    const sort = component(2, "SortOrders", "Sort orders", {
      IBGSortingEngine: { get_SortingColumns: async () => items("sorting columns", {
        get_Name: async () => "date", get_DisplayName: async () => "Date",
      }) },
    })
    const code = component(3, "ProcessOrders", "Process orders", { IBGJavaScriptEngine: { get_Script: async () => script } })
    return [module(0, () => flow("main workflow", [filter, sort, code]))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(result.modules[0].workflow.nodes.map((entry) => entry.settings), [
    { conditions: [{ name: "total", displayName: "Total", relationType: 3, relationLabel: ">=", compareValue: 100, caseSensitive: false }] },
    { sortingColumns: [{ name: "date", displayName: "Date" }] },
    { scriptLength: script.length, script },
  ])
})

// Loginom shows a date as the wall clock of the browser; a UTC instant reads as another day to the model.
test("gives a date as Loginom shows it, without a zone", async (t) => {
  const zone = process.env.TZ
  t.after(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })
  process.env.TZ = "Europe/Moscow"
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy }) => {
    const filter = component(1, "FilterOrders", "Filter orders", {
      IBGFilterDataEngine: { get_Filter: async () => proxy("filter", { get_Count: async () => 1, getItem: async () => proxy("filter row", {
        get_Name: async () => "date", get_CompareValueLowerBound: async () => new Date(2026, 11, 20),
        get_CompareValueUpperBound: async () => new Date(2026, 11, 31, 23, 59, 59, 500),
      }) }) },
    })
    return [module(0, () => flow("main workflow", [filter]))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  const [condition] = result.modules[0].workflow.nodes[0].settings.conditions
  assert.equal(condition.compareValueLowerBound, "2026-12-20 00:00:00")
  assert.equal(condition.compareValueUpperBound, "2026-12-31 23:59:59.500")
})

test("returns a script whole up to its own limit and marks a longer one truncated", async () => {
  const long = "x".repeat(MAX_INSPECT_SCRIPT_CHARS + 1)
  const fixture = nativeFixture({ scan: ({ component, flow, module }) => {
    const code = component(1, "LongScript", "Long script", { IBGJavaScriptEngine: { get_Script: async () => long } })
    return [module(0, () => flow("main workflow", [code]))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(result.modules[0].workflow.nodes[0].settings, { scriptLength: long.length, script: long.slice(0, MAX_INSPECT_SCRIPT_CHARS) })
  assert.equal(result.truncated, true)
})

// Getter names and values were read from a live Loginom 7.4.2 Join on 10.12.2026: a saved Join without a
// JoinType attribute reported 1, the second entry of the wizard's inner/left/right/full/difference list.
test("reads the join type, case sensitivity, joined key fields and key pairs of a Join", async () => {
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy }) => {
    const side = (name) => proxy(`key ${name}`, { get_Name: async () => name })
    const pair = (left, right) => () => proxy(`link ${left}`, { get_Left: async () => side(left), get_Right: async () => side(right) })
    const keys = [pair("operator_id", "operator_id"), pair("call_type", "type")]
    const join = component(1, "JoinReference", "Join reference", {
      IBGJoinDataEngine: {
        get_JoinType: async () => 1,
        get_CaseSensitive: async () => true,
        get_IncludeJoinedKeyFields: async () => false,
        get_Links: async () => proxy("links", { get_Count: async () => keys.length, getItem: async (index) => keys[index]() }),
      },
    })
    return [module(0, () => flow("main workflow", [join]))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(result.modules[0].workflow.nodes[0].settings, {
    joinType: "left",
    caseSensitive: true,
    includeJoinedKeyFields: false,
    keys: [{ left: "operator_id", right: "operator_id" }, { left: "call_type", right: "type" }],
  })
})

// The shape is the one the Enrich wizard of the web client 7.4.2 reads (EnrichDataWizard.js); no saved Enrich was at hand.
// A link is one main field with a place for each input: 0 is the main table, the lookups follow in the order of the inputs.
const enrichFixture = (links, { tables = 3, refused } = {}) => nativeFixture({ scan: ({ component, flow, module, proxy, collection }) => {
  const engine = {
    get_UsePrefixes: async () => false,
    get_ColumnNamePrefix: async () => "Enrich",
    get_JoinedCount: async () => tables - 1,
    get_Links: async () => collection("links", links.map((names, index) => () => proxy(`link ${index}`, {
      get_TableCount: async () => tables,
      Links: async (table) => {
        if (table === refused) throw Error("Native link failed")
        return proxy(`link ${index} table ${table}`, { get_Name: async () => names[table] ?? "" })
      },
    }))),
  }
  return [module(0, () => flow("main workflow", [
    component(1, "EnrichOrders", "Enrich orders", { IBGCustomUnionDataEngine: engine, IBGEnrichDataEngine: engine }),
  ]))]
} })

test("reads by which fields an Enrich finds the rows of each lookup", async () => {
  const fixture = enrichFixture([["city", "", "town"], ["store_id", "id", "store"]])

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(result.modules[0].workflow.nodes[0].settings, {
    usePrefixes: false,
    columnNamePrefix: "Enrich",
    joinedCount: 2,
    keys: [
      { port: 1, main: "store_id", lookup: "id" },
      { port: 2, main: "city", lookup: "town" },
      { port: 2, main: "store_id", lookup: "store" },
    ],
  })
  assert.equal(result.truncated, false)
})

test("tells an Enrich without keys from one whose keys Loginom did not give", async () => {
  const settingsOf = async (fixture) => (await inspectStoredPackage(fixture.page, options())).modules[0].workflow.nodes[0].settings

  assert.deepEqual((await settingsOf(enrichFixture([]))).keys, [])
  const unread = await settingsOf(enrichFixture([["store_id", "id"]], { tables: 2, refused: 1 }))
  assert.equal("keys" in unread, false)
  assert.deepEqual(unread.unread, ["keys"])
})

// A live Loginom 7.4.2 Calculator keeps its expressions in ExprColumns; its ColumnDefs hold only the input fields.
test("reads whole Calculator expressions from its expression columns", async () => {
  const expression = "If(total > 0, Round(margin / total * 100, 2), Null)".padEnd(900, " ")
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy }) => {
    const rows = (name, entries) => proxy(name, { get_Count: async () => entries.length, getItem: async (index) => proxy(`${name} ${index}`, entries[index]) })
    const calculator = component(1, "MarginShare", "Margin share", {
      IBGCalcData: {
        get_ColumnDefs: async () => rows("input fields", [{ get_Name: async () => "total", get_DisplayName: async () => "Total" }]),
        get_ExprColumns: async () => rows("expressions", [{
          get_Name: async () => "margin_share", get_DisplayName: async () => "Margin share", get_Expression: async () => expression,
          get_DataType: async () => 3, get_Intermediate: async () => false,
        }]),
      },
    })
    return [module(0, () => flow("main workflow", [calculator]))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(result.modules[0].workflow.nodes[0].settings.expressions, [
    { name: "margin_share", displayName: "Margin share", expression, dataType: 3, intermediate: false },
  ])
  assert.equal(result.truncated, false)
})

// Any engine without its own reader still reports its fields and its settable scalar properties (a getter with a
// matching setter), as observed on 21 Loginom 7.4.2 engine kinds. Technical tuning properties are left out.
test("reads the fields and settable scalar properties of an engine without its own reader", async () => {
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy }) => {
    const fields = [{ get_Name: async () => "amount", get_DisplayName: async () => "Amount", get_UsageType: async () => 3, get_DataType: async () => 3 }]
    const recovery = component(1, "FillGaps", "Fill gaps", {
      IBGDataRecoveryEngine: {
        get_ColumnDefs: async () => proxy("fields", { get_Count: async () => 1, getItem: async () => proxy("field", fields[0]) }),
        get_MaxNullsPercent: async () => 30, set_MaxNullsPercent: async () => undefined,
        get_OrderedSample: async () => true, set_OrderedSample: async () => undefined,
        get_MaxThreadCount: async () => 4, set_MaxThreadCount: async () => undefined,
        get_TuneDataSource: async () => proxy("tune", {}),
      },
    })
    return [module(0, () => flow("main workflow", [recovery]))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.deepEqual(result.modules[0].workflow.nodes[0].settings, {
    columns: [{ name: "amount", displayName: "Amount", usageType: 3, dataType: 3, usageLabel: "active", dataTypeLabel: "float" }],
    maxNullsPercent: 30,
    orderedSample: true,
  })
})

// Without the function a report cannot tell a sum from a count, and a row-number condition looks like a broken one.
// Loginom 7.4.2 hands out every extension of a column as IBGExtension, which offers only QueryInterface; the function mask
// is behind the extension's own interface, and an extension of another kind answers null.
const measured = ({ proxy, interfaces }, kind, columns) => {
  const items = (name, rows) => proxy(name, { get_Count: async () => rows.length, getItem: async (index) => proxy(`${name} ${index}`, rows[index]) })
  const extension = (own, methods) => ({ QueryInterface: async (iid) => iid === interfaces[own] ? proxy(own, methods()) : null })
  return { get_ColumnDefs: async () => items("columns", columns.map(([name, usageType, methods]) => ({
    get_Name: async () => name, get_UsageType: async () => usageType,
    get_Extensions: async () => items(`${name} extensions`, [extension("IBGOtherExtension", () => ({})), ...methods ? [extension(kind, methods)] : []]),
  }))) }
}
const functionsOf = (node) => node.settings.columns.map(({ name, aggregation, ...column }) => [name, aggregation, column.groupFunctions ?? column.aggregationTypes])

test("says what each measure of a grouping and of a cross table computes, and which one could not be read", async () => {
  const mask = (getter, value) => () => ({ [getter]: async () => value })
  const fixture = nativeFixture({ scan: (native) => {
    const grouping = native.component(1, "GroupOrders", "Group orders", {
      IBGGroupDataEngine: measured(native, "IBGGroupDataColumnDefExtension", [
        ["city", 6, mask("get_GroupFunctions", 2)], ["sum", 7, mask("get_GroupFunctions", 1)], ["both", 7, mask("get_GroupFunctions", 2 | 256)],
        ["none", 7, mask("get_GroupFunctions", 0)], ["newer", 7, mask("get_GroupFunctions", 1 << 14)], ["absent", 7],
        ["refused", 7, () => ({ get_GroupFunctions: async () => { throw Error("Property unavailable") } })],
      ]),
    })
    const cross = native.component(2, "CrossOrders", "Cross orders", {
      IBGCrossTabEngine: measured(native, "IBGCrossTabColumnDefExtension", [
        ["city", 3, mask("get_AggregationTypes", 1)], ["amount", 7, mask("get_AggregationTypes", 32 | 128)], ["absent", 7],
      ]),
    })
    return [native.module(0, () => native.flow("main workflow", [grouping, cross]))]
  } })

  const [grouping, cross] = (await inspectStoredPackage(fixture.page, options())).modules[0].workflow.nodes

  assert.deepEqual(functionsOf(grouping), [
    ["city", undefined, undefined], ["sum", "sum", undefined], ["both", "count, unique_count", undefined],
    ["none", "none", undefined], ["newer", "unread", 1 << 14], ["absent", "unread", undefined], ["refused", "unread", undefined],
  ])
  assert.deepEqual(functionsOf(cross), [["city", undefined, undefined], ["amount", "stddev, unique_count", undefined], ["absent", "unread", undefined]])
})

// The getter name is the property name of the wizard records that client/lib reads (RowNumberer).
test("says which filter condition is by row number", async () => {
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy }) => {
    const items = (name, rows) => proxy(name, { get_Count: async () => rows.length, getItem: async (index) => proxy(`${name} ${index}`, rows[index]) })
    const condition = (name, byRow) => ({
      get_Name: async () => name, get_DisplayName: async () => name, get_RelationType: async () => 1, get_RowNumberer: async () => byRow,
    })
    const filter = component(2, "FilterOrders", "Filter orders", {
      IBGFilterDataEngine: { get_Filter: async () => items("filter", [condition("", 1), condition("total", 0)]) },
    })
    return [module(0, () => flow("main workflow", [filter]))]
  } })

  const [filter] = (await inspectStoredPackage(fixture.page, options())).modules[0].workflow.nodes

  assert.deepEqual(filter.settings.conditions, [
    { rowNumber: true, relationType: 1, relationLabel: "<=" },
    { name: "total", displayName: "total", relationType: 1, relationLabel: "<=" },
  ])
})

test("names every function the agent can set in a grouping and in a cross table", () => {
  for (const [key, functions] of [["groupFunctions", GROUPING_FUNCTIONS], ["aggregationTypes", CROSSTABLE_FUNCTIONS]]) {
    const measures = Object.values(functions).map(({ bit }) => ({ usageType: 7, [key]: bit }))
    const result = normalizePackageInspection(inspection([workflow({ nodes: [node(1, { settings: { columns: measures } })] })]))
    assert.deepEqual(result.modules[0].workflow.nodes[0].settings.columns.map((column) => column.aggregation), Object.keys(functions))
  }
})

// Live P2a (36 nodes) took 50-120 s at ~52 ms per native call and exceeded the product budget: the reader waited
// for one server round trip after another. CPU throttling barely changed it, so the round trips are the cost.
function mediumPackage({ component, flow, edge, module, proxy }) {
  const rows = (name, count, make) => proxy(name, { get_Count: async () => count, getItem: async (index) => proxy(`${name} ${index}`, make(index)) })
  const calculators = Array.from({ length: 36 }, (_, index) => component(20 + index, `Calc${index}`, `Calc ${index}`, {
    IBGCalcData: {
      get_ColumnDefs: async () => rows(`fields ${index}`, 8, (row) => ({ get_Name: async () => `f${row}`, get_DisplayName: async () => `F ${row}`,
        get_UsageType: async () => 3, get_DataType: async () => 3 })),
      get_ExprColumns: async () => rows(`expressions ${index}`, 8, (row) => ({ get_Name: async () => `e${row}`, get_DisplayName: async () => `E ${row}`,
        get_Expression: async () => `f${row} + ${index}`, get_DataType: async () => 3, get_Intermediate: async () => false })),
    },
  }, {
    get_InputPorts: async () => rows(`inputs ${index}`, 1, () => ({ get_Guid: async () => guid(5000 + index), get_Name: async () => "Input", get_DisplayName: async () => "Input" })),
    get_OutputPorts: async () => rows(`outputs ${index}`, 1, () => ({ get_Guid: async () => guid(6000 + index), get_Name: async () => "Output", get_DisplayName: async () => "Output" })),
  }))
  const links = Array.from({ length: 40 }, (_, index) => edge(`link ${index}`, 20 + index % 36, 20 + (index + 1) % 36))
  return [module(0, () => flow("main workflow", calculators, links))]
}

test("reads a medium package in bounded server round trips with an unchanged result", async () => {
  const expected = await inspectStoredPackage(nativeFixture({ scan: mediumPackage }).page, options())
  const fixture = nativeFixture({ scan: mediumPackage, latency: 4 })
  const started = Date.now()
  const result = await inspectStoredPackage(fixture.page, options())
  const elapsed = Date.now() - started
  assert.deepEqual(result, expected)
  assert.equal(result.stats.nodeCount, 36)
  assert.equal(result.stats.linkCount, 40)
  assert.deepEqual(result.modules[0].workflow.nodes[5].settings.expressions.map(row => row.name), ["e0", "e1", "e2", "e3", "e4", "e5", "e6", "e7"])
  // About 1 900 sequential round trips before (over 7 s here); a bounded reader needs a few hundred.
  assert.ok(elapsed < 3500, `inspection took ${elapsed} ms at 4 ms per native call`)
})

test("applies node and link limits across modules while reporting exports past the node limit", async () => {
  const fixture = nativeFixture({ scan: ({ component, flow, edge, module, storedExport }) => {
    const nodes = Array.from({ length: MAX_INSPECT_NODES }, (_, index) => component(10_000 + index, `Order${index}`, "Order", {}))
    const links = Array.from({ length: MAX_INSPECT_LINKS }, (_, index) => edge(`link ${index}`, 10_002, 10_003))
    return [
      module(0, () => flow("first workflow", nodes.slice(0, 2), [edge("first link", 10_000, 10_001)])),
      module(1, () => flow("second workflow", [...nodes.slice(2), storedExport], links)),
    ]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.equal(result.truncated, true)
  assert.equal(result.stats.nodeCount, MAX_INSPECT_NODES)
  assert.equal(result.stats.linkCount, MAX_INSPECT_LINKS)
  assert.equal(result.exportsPresent[0]?.guid, guid(3))
})

test("bounds nested workflow projection while discovering deeper exports", async () => {
  const fixture = nativeFixture({ scan: ({ component, flow, module, proxy, storedExport }) => {
    const nested = (depth) => flow(`flow ${depth}`, depth > MAX_INSPECT_DEPTH ? [storedExport] : [
      component(100 + depth, `Group${depth}`, `Group ${depth}`, { IBGModelGenericComponentEngine: {
        get_Model: async () => proxy(`work unit ${depth}`, { get_WorkFlow: async () => nested(depth + 1) }),
      } }),
    ])
    return [module(0, () => nested(0))]
  } })

  const result = await inspectStoredPackage(fixture.page, options())

  assert.equal(result.truncated, true)
  assert.equal(result.stats.submodelCount, MAX_INSPECT_DEPTH)
  assert.equal(result.exportsPresent[0]?.guid, guid(3))
})

test("refuses an unowned workspace or unavailable export probes before opening", async () => {
  for (const state of [{ pageOrigin: "https://foreign.test" }, { connected: false }, { account: "another" }, { count: 1 },
    { missingInterface: "IBGExportTextFile" }, { missingInterface: "IBGModelGenericComponentEngine" }]) {
    const fixture = nativeFixture(state)
    await assert.rejects(inspectStoredPackage(fixture.page, options()))
    assert.deepEqual(fixture.events, [])
  }
})

test("resolves the personal folder alias for the native open and binds the reply to the requested path", async () => {
  const fixture = nativeFixture()
  const personalPath = "/user/Stored.lgp"
  const result = await inspectStoredPackage(fixture.page, { ...options(), path: personalPath })
  assert.deepEqual(fixture.events[0], [`/${username}/Stored.lgp`, true, false])
  assert.equal(result.path, personalPath)
})

test("closes and disposes the package after read or cleanup failure", async () => {
  for (const state of [{ modified: null }, { probeError: "IBGExportTextFile" }, { closeError: true },
    { disposeError: "ReadOrders IBGImportTextFile" }]) {
    const fixture = nativeFixture(state)
    await assert.rejects(inspectStoredPackage(fixture.page, options()))
    assert.deepEqual(fixture.events, [[path, true, false], ...fixture.acquisitions.toReversed().map((label) => `dispose ${label}`),
      "close package", "dispose package"])
  }
})

// The native text can name the server or the account: only the kind of the refusal leaves the page.
test("names why a package did not open without repeating the native text", async () => {
  const native = Error(`Could not open for ${username} at ${origin}`)
  const os = (code, text) => Error(`System error, (OS Code ${code}): ${text}`)
  const asked = []
  const exists = (answer) => ({ async FileExists(file) {
    asked.push(file)
    if (answer instanceof Error) throw answer
    return answer
  } })
  for (const [failure, storage, message] of [
    [native, exists(false), "LOGINOM_PACKAGE_NOT_FOUND"],
    [undefined, exists(false), "LOGINOM_PACKAGE_NOT_FOUND"],
    [os(13, "Permission denied"), exists(false), "LOGINOM_PACKAGE_ACCESS_DENIED"],
    [new EPrivilege("No rights"), exists(true), "LOGINOM_PACKAGE_ACCESS_DENIED"],
    [native, exists(os(13, "Permission denied")), "LOGINOM_PACKAGE_ACCESS_DENIED"],
    [native, exists(true), "LOGINOM_PACKAGE_INSPECT_FAILED"],
    [native, exists(native), "LOGINOM_PACKAGE_INSPECT_FAILED"],
    [native, undefined, "LOGINOM_PACKAGE_INSPECT_FAILED"],
  ]) {
    const fixture = nativeFixture({ storage, unopened: true, beforeOpen: () => { if (failure) throw failure } })
    await assert.rejects(inspectStoredPackage(fixture.page, { ...options(), path: "/user/Stored.lgp" }), { message })
    assert.deepEqual(fixture.events, [[`/${username}/Stored.lgp`, true, false]])
  }
  assert.deepEqual([...new Set(asked)], [`/${username}/Stored.lgp`])
})

test("a package that opened but could not be read is not called missing", async () => {
  const fixture = nativeFixture({ modified: null, storage: { FileExists: async () => false } })
  await assert.rejects(inspectStoredPackage(fixture.page, options()), { message: "LOGINOM_PACKAGE_INSPECT_FAILED" })
})

test("a deadline that passes while the package opens is a timeout, whatever the file", async () => {
  const fixture = nativeFixture({
    storage: { FileExists: async () => false },
    beforeOpen: () => new Promise((_, reject) => setTimeout(() => reject(Error("Interrupted")), 60)),
  })
  await assert.rejects(inspectStoredPackage(fixture.page, { ...options(), deadline: Date.now() + 30 }),
    { message: "LOGINOM_PACKAGE_INSPECT_TIMEOUT" })
})

test("does not enter the native runtime after cancellation or deadline expiry", async (t) => {
  for (const constraints of [{ signal: AbortSignal.abort() }, { deadline: 0 }]) {
    const page = { evaluate: t.mock.fn() }
    await assert.rejects(inspectStoredPackage(page, { ...options(), ...constraints }))
    assert.equal(page.evaluate.mock.callCount(), 0)
  }
})

test("an in-flight cancellation rejects after the opened package is closed", async () => {
  const opening = Promise.withResolvers()
  const resumeOpen = Promise.withResolvers()
  const fixture = nativeFixture({ beforeOpen: () => {
    opening.resolve()
    return resumeOpen.promise
  } })
  const controller = new AbortController()
  const reason = Error("Cancelled while opening")
  const result = inspectStoredPackage(fixture.page, { ...options(), signal: controller.signal })

  await opening.promise
  controller.abort(reason)
  assert.deepEqual(fixture.events, [[path, true, false]])
  resumeOpen.resolve()

  await assert.rejects(result, reason)
  assert.equal(fixture.modifiedReads.length, 0)
  assert.deepEqual(fixture.events, [[path, true, false], "close package", "dispose package"])
})

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { hiddenExports, nodeReadExports, readPackageGraph } from "../lib/node-read-exports.mjs";

const text = { guid: "csv", label: "Выгрузка CSV", type: "exports.text" };
const database = { guid: "database", label: "Выгрузка БД", type: "bg-vendor-icon-exportdb" };
const graph = {
  nodes: [
    { guid: "source", label: "Импорт", type: "imports.text" },
    text,
    database,
    { guid: "filter", label: "Фильтр", type: "transform.filter_data" },
    { guid: "result", label: "Итог", type: "transform.group_data" },
    { guid: "excel", label: "Соседняя выгрузка", type: "exports.excel" },
  ],
  links: [
    { source: "source", target: "csv" },
    { source: "csv", target: "filter" },
    { source: "csv", target: "filter" },
    { source: "csv", target: "result" },
    { source: "filter", target: "result" },
    { source: "database", target: "result" },
    { source: "result", target: "excel" },
  ],
};

const around = (type, extra = {}) => ({
  nodes: [text, { guid: "node", label: "Узел", type, ...extra }, { guid: "result", label: "Итог", type: "transform.enrich_data" }],
  links: [{ source: "csv", target: "node" }, { source: "node", target: "result" }],
});

test("lists the selected export and transitive predecessors, excluding downstream and unrelated branches", () => {
  assert.deepEqual(nodeReadExports(graph, ["result"]), { exports: [text, { ...database, type: "exports.native" }], hidden: [] });
  assert.deepEqual(nodeReadExports(graph, ["csv"]).exports, [text]);
  assert.deepEqual(nodeReadExports(graph, ["source"]), { exports: [], hidden: [] });
});

test("a scheme that does not hold together gives no list", () => {
  assert.throws(() => nodeReadExports(graph, ["missing"]), /LOGINOM_EXPORT_PLAN_UNAVAILABLE/);
  assert.throws(() => nodeReadExports({ ...graph, links: [{ source: "elsewhere", target: "result" }] }, ["result"]), /LOGINOM_EXPORT_PLAN_UNAVAILABLE/);
});

test("nodes that run nothing outside do not stop the check, and exports behind them are still found", () => {
  for (const type of ["bg-vendor-icon-wsdlclientconnection", "bg-vendor-icon-1cv8connection", "bg-vendor-icon-modelconnectionreference",
    "bg-vendor-icon-sqliteunidacdbconnection", "bg-vendor-icon-forecast", "integration.soap_request"])
    assert.deepEqual(nodeReadExports(around(type), ["result"]), { exports: [text], hidden: [] }, type);
});

test("a program and an SQL script count as exports", () => {
  for (const type of ["bg-vendor-icon-execcmd", "bg-vendor-icon-sqlscript", "bg-vendor-icon-dbexport", "bg-vendor-icon-kafkaexport"])
    assert.deepEqual(nodeReadExports(around(type), ["result"]).exports.map((node) => node.guid), ["csv", "node"], type);
});

test("a node whose work the scheme does not show is looked at from the inside", () => {
  for (const [type, extra] of [["control.supernode"], ["control.loop"], ["bg-vendor-icon-referencenode"], ["bg-vendor-icon-execnode"],
    ["bg-vendor-icon-unknown"], ["bg-vendor-icon-nullvendor", { boundary_role: "input" }]])
    assert.deepEqual(nodeReadExports(around(type, extra), ["result"]).hidden.map((node) => node.guid), ["node"], type);
});

/**
 * A package as the Loginom window holds it. `kind` is the vendor name between IBG and ComponentVendor, `links` go from
 * node to node in one scenario, `order` are its execution-order links. Loginom 7.4.2 throws when it is asked about an
 * interface its server does not know, whatever the node (measured 25.12.2026).
 */
function openPackage(scenario, { documentId = "document", workflowId = "document-1", files = false } = {}) {
  const session = {}, list = (items) => ({ get_Count: async () => items.length, getItem: async (index) => items[index] });
  const known = ["IBGClassVendorInfo", "IBGModelGenericComponentEngine", "IBGLoopComponent", "IBGReferenceNodeComponentEngine", "IBGExecNodeComponent", "IBGExportTextFile"];
  const refused = ["IBGExportTableau", "IBGExecCmdEngine"];
  const answers = (interfaces) => ({ QueryInterface: async (kind) => {
    if (refused.includes(kind)) throw Error("Недопустимое значение параметра type: bg." + kind);
    return interfaces[kind] ?? null;
  } });
  const flow = ({ nodes = [], service = [], links = [], order = [] }) => {
    const made = new Map([...nodes, ...service].map((item) => [item.guid, node(item)]));
    const link = ([source, target]) => {
      const port = (guid) => async () => ({ get_Parent: async () => ({ get_ParentNode: async () => made.get(guid) ?? node({ guid }) }) });
      return { get_SourcePort: port(source), get_TargetPort: port(target) };
    };
    const variables = node({ guid: "variables", kind: "ModelVariables" });
    return { get_Nodes: async () => list(nodes.map(({ guid }) => made.get(guid))),
      get_ServiceNodes: async () => list([variables, ...service.map(({ guid }) => made.get(guid))]),
      get_Links: async () => list(links.map(link)), get_ServiceLinks: async () => list([...order, ...nodes.flatMap(({ guid, refers }) => refers ? [[refers, guid]] : [])].map(link)) };
  };
  const node = ({ guid, kind, body, broken, refers }) => {
    const model = { get_Model: async () => broken ? null : { get_WorkFlow: async () => flow(body) } };
    const engine = answers({
      ...((kind === "ModelGeneric" || broken) && { IBGModelGenericComponentEngine: model }),
      ...(kind === "Loop" && body && { IBGLoopComponent: model }),
      ...(refers && { IBGReferenceNodeComponentEngine: { get_ReferencedNode: async () => ({ get_Guid: async () => refers }) } }),
    });
    return { get_Guid: async () => guid, get_DisplayName: async () => guid.toUpperCase(), get_Name: async () => "",
      get_Component: async () => ({ ...answers({}), get_Engine: async () => engine }),
      get_Vendor: async () => kind ? answers({ IBGClassVendorInfo: { get_Name: async () => "IBG" + kind + "ComponentVendor" } }) : null };
  };
  class PackageTreeNode {}
  const unit = { get_WorkFlow: async () => flow(scenario) };
  const pack = Object.assign(new PackageTreeNode(), { Package: { $S: session, get_ModelUnits: async () => list([{ get_ModelUnit: async () => unit }]) } });
  const card = { Controller: { Node: { data: { node: files ? undefined : { ParentNode: pack } } } } };
  const receipts = new Map([["prepared", { phase: "verified", workflowId: "document-1", tab: { isConnected: true }, packageNode: pack }]]);
  const form = { Items: { Workspace: { getActiveTab: () => card } }, FMapTree: { FServerConnection: { Connected: true, Session: {} } } };
  const read = vm.runInNewContext("(" + readPackageGraph.toString() + ")", { setTimeout, clearTimeout, __loginomDockPreparationV1: { id: "document", receipts },
    bg: { ...Object.fromEntries([...known, ...refused].map((name) => [name, name])), app: { PackageTreeNode, Application: { FInstance: { FMainForm: form } } } } });
  return read({ documentId, workflowId, budgetMs: 2000 }).then((value) => JSON.parse(JSON.stringify(value)));
}

const input = { guid: "in", kind: "ModelInput" }, output = { guid: "out", kind: "ModelOutput" };
/** What the person is asked about before `guid`, whose own work the scheme does not show, is run. */
async function asked(scenario, guid = "sub", target = guid, approved = []) {
  const look = await openPackage(scenario);
  assert.equal(look.failed, undefined);
  return hiddenExports({ exports: [], hidden: [{ guid, label: "Узел" }] }, [target], look, approved).map((node) => [node.guid, node.type]);
}
const submodel = (body, more = {}) => ({
  nodes: [{ guid: "import", kind: "ImportTextFile" }, { guid: "sub", kind: "ModelGeneric", body: { service: [input, output], ...body } }, ...(more.nodes ?? [])],
  links: [["import", "sub"], ...(more.links ?? [])], order: more.order,
});

test("a submodel without exports raises no question, whatever Loginom refuses to be asked about", async () => {
  assert.deepEqual(await asked(submodel({
    nodes: [{ guid: "calc", kind: "CalcData" }, { guid: "loop", kind: "Forecast" }],
    links: [["in", "calc"], ["calc", "loop"], ["loop", "out"]],
  })), []);
  // An import from a database stands next to a reference to its connection, which lies outside the scenario and runs nothing.
  assert.deepEqual(await asked(submodel({
    nodes: [{ guid: "base", kind: "ModelConnectionReference", refers: "connection" }, { guid: "db", kind: "DBImport" }],
    links: [["base", "db"], ["db", "out"]],
  })), []);
});

test("an export inside a submodel is asked about when its output waits for it, and not when it is a side branch", async () => {
  const nodes = [{ guid: "calc", kind: "CalcData" }, { guid: "csv", kind: "ExportTextFile" }, { guid: "last", kind: "Sorting" }];
  const links = [["in", "calc"], ["calc", "csv"], ["calc", "last"], ["last", "out"]];
  // Loginom 7.4.2 leaves the side branch alone and runs it before a node that an execution-order link puts after it.
  assert.deepEqual(await asked(submodel({ nodes, links })), []);
  assert.deepEqual(await asked(submodel({ nodes, links, order: [["csv", "last"]] })), [["csv", "exports.text"]]);
  assert.deepEqual(await asked(submodel({ nodes, links }, { nodes: [{ guid: "db", kind: "DBExport" }], order: [["db", "sub"]] })), [["db", "exports.native"]]);
});

test("only the node inside that cannot be told is named", async () => {
  for (const kind of ["ExecCmd", "ExportTableau", "SQLScript"])
    assert.deepEqual(await asked(submodel({ nodes: [{ guid: "node", kind }], links: [["in", "node"], ["node", "out"]] })), [["node", "exports.native"]], kind);
  for (const kind of ["ExecNode", "SomethingNew", undefined])
    assert.deepEqual(await asked(submodel({ nodes: [{ guid: "calc", kind: "CalcData" }, { guid: "node", kind }], links: [["in", "calc"], ["calc", "node"], ["node", "out"]] })),
      [["node", "exports.hidden"]], String(kind));
});

test("nested submodels and loops are followed; a loop runs all it holds", async () => {
  const inner = { nodes: [{ guid: "calc", kind: "CalcData" }, { guid: "csv", kind: "ExportTextFile" }], service: [{ guid: "in", kind: "ModelInput" }, { guid: "out", kind: "ModelOutput" }],
    links: [["in", "calc"], ["calc", "csv"], ["calc", "out"]] };
  const holding = (kind, body) => submodel({ nodes: [{ guid: "nested", kind, body }], links: [["in", "nested"], ["nested", "out"]] });
  assert.deepEqual(await asked(holding("ModelGeneric", inner)), []);
  assert.deepEqual(await asked(holding("ModelGeneric", { ...inner, order: [["csv", "out"]] })), [["csv", "exports.text"]]);
  assert.deepEqual(await asked(holding("Loop", inner)), [["csv", "exports.text"]]);
  assert.deepEqual(await asked(holding("Loop")), [["nested", "exports.hidden"]]);
  // Without an output nothing says what the submodel is run for.
  assert.deepEqual(await asked(holding("ModelGeneric", { ...inner, service: [{ guid: "in", kind: "ModelInput" }], links: inner.links.slice(0, 2) })), [["csv", "exports.text"]]);
});

test("reading inside a submodel goes on to what feeds it, and a reference to the node it stands for", async () => {
  const scenario = submodel({ nodes: [{ guid: "calc", kind: "CalcData" }], links: [["in", "calc"], ["calc", "out"]] },
    { nodes: [{ guid: "csv", kind: "ExportTextFile" }, { guid: "other", kind: "ExportTextFile" }, { guid: "ref", kind: "ReferenceNode", refers: "sub" }, { guid: "lost", kind: "ReferenceNode", refers: "elsewhere" }],
      order: [["csv", "import"]] });
  assert.deepEqual(await asked(scenario, "in"), [["csv", "exports.text"]]);
  assert.deepEqual(await asked(scenario, "ref"), [["csv", "exports.text"]]);
  assert.deepEqual(await asked(scenario, "lost"), [["lost", "exports.hidden"]]);
});

test("the input of another submodel is not taken for this one, though Loginom gives both the same id", async () => {
  const body = (guid) => ({ nodes: [{ guid, kind: "CalcData" }], service: [input, output], links: [["in", guid], [guid, "out"]] });
  const scenario = { nodes: [{ guid: "csv", kind: "ExportTextFile" }, { guid: "first", kind: "ModelGeneric", body: body("calc") }, { guid: "second", kind: "ModelGeneric", body: body("other") }],
    order: [["csv", "first"]] };
  assert.deepEqual(await asked(scenario, "in", "calc"), [["csv", "exports.text"]]);
  assert.deepEqual(await asked(scenario, "in", "other"), []);
});

test("the exports the scheme shows stay in the list next to those found inside", async () => {
  const plan = nodeReadExports(around("control.supernode"), ["result"]);
  const look = await openPackage({ nodes: [{ guid: "result", kind: "EnrichData" }, { guid: "node", kind: "ModelGeneric", body: { nodes: [{ guid: "sql", kind: "SQLScript" }], service: [input, output], links: [["in", "out"]], order: [["sql", "out"]] } }] });
  assert.deepEqual(hiddenExports(plan, ["result"], look), [text, { guid: "sql", label: "SQL", type: "exports.native" }]);
  // Nothing could be read: the person decides about the node itself.
  assert.deepEqual(hiddenExports(plan, ["result"]), [text, { guid: "node", label: "Узел", type: "exports.hidden" }]);
});

test("several starting nodes give one list, and what the person has agreed to is not asked about again", async () => {
  assert.deepEqual(nodeReadExports(graph, ["csv", "database"]).exports.map((node) => node.guid), ["csv", "database"]);
  const plan = nodeReadExports(graph, ["result"]);
  assert.deepEqual(hiddenExports(plan, ["result"], undefined, [text]).map((node) => node.guid), ["database"]);
  assert.deepEqual(hiddenExports(plan, ["result"], undefined, [{ ...text, type: "exports.excel" }]).map((node) => node.guid), ["csv", "database"]);

  const scenario = submodel({ nodes: [{ guid: "calc", kind: "CalcData" }, { guid: "sql", kind: "SQLScript" }], links: [["in", "calc"], ["calc", "out"]], order: [["sql", "calc"]] },
    { nodes: [{ guid: "csv", kind: "ExportTextFile" }], order: [["csv", "import"]] });
  assert.deepEqual(await asked(scenario, "in", "calc"), [["csv", "exports.text"]]);
  // The person agreed to the submodel when its inside could not be read: the script inside is covered, nothing else is.
  assert.deepEqual(hiddenExports({ exports: [], hidden: [{ guid: "sub", label: "SUB" }] }, ["sub"], undefined, [{ guid: "sub", type: "exports.hidden" }]), []);
  assert.deepEqual(await asked(scenario, "sub"), [["csv", "exports.text"], ["sql", "exports.native"]]);
  assert.deepEqual(await asked(scenario, "sub", "sub", [{ guid: "sub", type: "exports.hidden" }]), []);
  // The other way round: the script was agreed to by name, and now nothing can be read, so the submodel is a new question.
  assert.deepEqual(hiddenExports({ exports: [], hidden: [{ guid: "sub", label: "SUB" }] }, ["sub"], undefined, [{ guid: "sql", type: "exports.native" }]), [{ guid: "sub", label: "SUB", type: "exports.hidden" }]);
});

test("consent to the input of a submodel is for one run: every submodel gives it the same id", () => {
  const plan = nodeReadExports(around("bg-vendor-icon-nullvendor", { boundary_role: "input" }), ["result"]);
  assert.deepEqual(hiddenExports(plan, ["result"]).find((node) => node.guid === "node"), { guid: "node", label: "Узел", type: "exports.hidden", once: true });
});

test("a package that cannot be read whole gives no list rather than a shorter one", async () => {
  assert.match((await openPackage({ nodes: [{ guid: "sub", kind: "ModelGeneric", broken: true }] })).failed, /submodel unavailable/);
  assert.match((await openPackage({ nodes: [{ guid: "csv", kind: "ExportTextFile" }], links: [["gone", "csv"]] })).failed, /link/);
  assert.match((await openPackage({ nodes: [{ guid: "csv", kind: "ExportTextFile" }] }, { documentId: "another" })).failed, /lost its owner/);
});

// Hunt 02b, 27.12.2026: the switch to the full Excel file comes right after its upload, which leaves Files in front. The
// scheme cannot be looked at there, the package read lost its owner, and every repeat got «still redrawing the scheme».
test("the prepared package is read while the Files tab stands in front of it", async () => {
  const scenario = { nodes: [{ guid: "csv", kind: "ExportTextFile" }, { guid: "import", kind: "ImportExcel" }], links: [], order: [["csv", "import"]] };
  assert.deepEqual(await openPackage(scenario, { files: true }), await openPackage(scenario));
  assert.match((await openPackage(scenario, { files: true, workflowId: "document-2" })).failed, /lost its owner/);
});

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { hiddenExports, nodeReadExports, readPackageExports } from "../lib/node-read-exports.mjs";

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
  assert.deepEqual(nodeReadExports(graph, "result"), { exports: [text, { ...database, type: "exports.native" }], hidden: [] });
  assert.deepEqual(nodeReadExports(graph, "csv").exports, [text]);
  assert.deepEqual(nodeReadExports(graph, "source"), { exports: [], hidden: [] });
});

test("a scheme that does not hold together gives no list", () => {
  assert.throws(() => nodeReadExports(graph, "missing"), /LOGINOM_EXPORT_PLAN_UNAVAILABLE/);
  assert.throws(() => nodeReadExports({ ...graph, links: [{ source: "elsewhere", target: "result" }] }, "result"), /LOGINOM_EXPORT_PLAN_UNAVAILABLE/);
});

test("nodes that run nothing outside do not stop the check, and exports behind them are still found", () => {
  for (const type of ["bg-vendor-icon-wsdlclientconnection", "bg-vendor-icon-1cv8connection", "bg-vendor-icon-modelconnectionreference",
    "bg-vendor-icon-sqliteunidacdbconnection", "bg-vendor-icon-forecast", "integration.soap_request"])
    assert.deepEqual(nodeReadExports(around(type), "result"), { exports: [text], hidden: [] }, type);
});

test("a program and an SQL script count as exports", () => {
  for (const type of ["bg-vendor-icon-execcmd", "bg-vendor-icon-sqlscript", "bg-vendor-icon-dbexport", "bg-vendor-icon-kafkaexport"])
    assert.deepEqual(nodeReadExports(around(type), "result").exports.map((node) => node.guid), ["csv", "node"], type);
});

test("a node that hides others says where their exports may be", () => {
  for (const [type, scope, extra] of [["control.supernode", "node"], ["control.loop", "node"], ["bg-vendor-icon-referencenode", "package"],
    ["bg-vendor-icon-execnode", "package"], ["bg-vendor-icon-unknown", "package"], ["bg-vendor-icon-nullvendor", "package", { boundary_role: "input" }]])
    assert.deepEqual(nodeReadExports(around(type, extra), "result").hidden.map((node) => [node.guid, node.scope]), [["node", scope]], type);
});

test("exports behind hidden nodes are those that would run, and the person is asked when they cannot be read", () => {
  const plan = nodeReadExports(around("control.supernode"), "result");
  const inner = { guid: "inner", label: "Внутри", within: ["node"] }, other = { guid: "other", label: "В другом месте", within: [] };
  const names = (found) => hiddenExports(plan, found).map((node) => [node.guid, node.type]);
  assert.deepEqual(names({ exports: [other], references: [] }), [["csv", "exports.text"]]);
  assert.deepEqual(names({ exports: [inner, other], references: [] }), [["csv", "exports.text"], ["inner", "exports.native"]]);
  // A reference inside the submodel may run anything in the package.
  assert.deepEqual(names({ exports: [other], references: [{ guid: "ref", within: ["node"] }] }), [["csv", "exports.text"], ["other", "exports.native"]]);
  assert.deepEqual(names(null), [["csv", "exports.text"], ["node", "exports.hidden"]]);
  const reference = nodeReadExports(around("bg-vendor-icon-referencenode"), "result");
  assert.deepEqual(hiddenExports(reference, { exports: [other], references: [] }).map((node) => node.guid), ["csv", "other"]);
});

/** A package as the Loginom window holds it: `kinds` are the interfaces a node's engine answers to. */
function openPackage(nodes, { documentId = "document" } = {}) {
  const session = {}, list = (items) => ({ get_Count: async () => items.length, getItem: async (index) => items[index] });
  const names = ["IBGExportTextFile", "IBGSQLScriptEngine", "IBGModelGenericComponentEngine", "IBGLoopComponent", "IBGReferenceNodeComponentEngine", "IBGExecNodeComponent"];
  const flow = (items) => ({ get_Nodes: async () => list(items.map(node)), get_ServiceNodes: async () => list([{ get_Component: async () => null }]) });
  const node = ({ guid, kinds = [], body, broken }) => {
    const ask = { QueryInterface: async (kind) => kinds.includes(kind) ? { get_Model: async () => broken ? null : { get_WorkFlow: async () => flow(body ?? []) } } : null };
    return { get_Guid: async () => guid, get_DisplayName: async () => guid.toUpperCase(), get_Name: async () => guid, get_Component: async () => ({ ...ask, get_Engine: async () => ask }) };
  };
  class PackageTreeNode {}
  const pack = Object.assign(new PackageTreeNode(), { Package: { $S: session, get_ModelUnits: async () => list([{ get_ModelUnit: async () => flowUnit }]) } });
  const flowUnit = { get_WorkFlow: async () => flow(nodes) }, card = { Controller: { Node: { data: { node: { ParentNode: pack } } } } };
  const form = { Items: { Workspace: { getActiveTab: () => card } }, FMapTree: { FServerConnection: { Connected: true, Session: {} } } };
  const read = vm.runInNewContext("(" + readPackageExports.toString() + ")", { setTimeout, clearTimeout, __loginomDockPreparationV1: { id: "document" },
    bg: { ...Object.fromEntries(names.map((name) => [name, name])), app: { PackageTreeNode, Application: { FInstance: { FMainForm: form } } } } });
  return read({ documentId, budgetMs: 2000 }).then((value) => JSON.parse(JSON.stringify(value)));
}

test("the open package is read whole: exports and references in submodels and loops, with the nodes around them", async () => {
  const found = await openPackage([
    { guid: "import" },
    { guid: "csv", kinds: ["IBGExportTextFile"] },
    { guid: "sub", kinds: ["IBGModelGenericComponentEngine"], body: [{ guid: "loop", kinds: ["IBGLoopComponent"], body: [{ guid: "sql", kinds: ["IBGSQLScriptEngine"] }] }, { guid: "run", kinds: ["IBGExecNodeComponent"] }] },
  ]);
  assert.deepEqual(found, {
    exports: [{ guid: "csv", within: [], label: "CSV" }, { guid: "sql", within: ["sub", "loop"], label: "SQL" }],
    references: [{ guid: "run", within: ["sub"] }],
  });
});

test("a package that cannot be read whole gives no list rather than a shorter one", async () => {
  assert.match((await openPackage([{ guid: "sub", kinds: ["IBGModelGenericComponentEngine"], broken: true }])).failed, /submodel unavailable/);
  assert.match((await openPackage([{ guid: "csv", kinds: ["IBGExportTextFile"] }], { documentId: "another" })).failed, /lost its owner/);
});

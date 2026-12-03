import assert from "node:assert/strict";
import test from "node:test";
import { nodeReadExports } from "../lib/node-read-exports.mjs";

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

test("lists the selected export and transitive predecessors, excluding downstream and unrelated branches", () => {
  assert.deepEqual(nodeReadExports(graph, "result"), [text, { ...database, type: "exports.native" }]);
  assert.deepEqual(nodeReadExports(graph, "csv"), [text]);
  assert.deepEqual(nodeReadExports(graph, "source"), []);
});

test("missing and opaque nodes cannot establish an export list", () => {
  assert.throws(() => nodeReadExports(graph, "missing"), /LOGINOM_EXPORT_PLAN_UNAVAILABLE/);
  assert.throws(() => nodeReadExports({
    ...graph,
    nodes: [...graph.nodes, { guid: "nested", label: "Подмодель", type: "control.supernode" }],
    links: [...graph.links, { source: "nested", target: "result" }],
  }, "result"), /LOGINOM_EXPORT_PLAN_UNAVAILABLE/);
});

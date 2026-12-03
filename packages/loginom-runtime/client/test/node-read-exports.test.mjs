import { expect, test } from "bun:test";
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
  expect(nodeReadExports(graph, "result")).toEqual([text, { ...database, type: "exports.native" }]);
  expect(nodeReadExports(graph, "csv")).toEqual([text]);
  expect(nodeReadExports(graph, "source")).toEqual([]);
});

test("missing and opaque nodes cannot establish an export list", () => {
  expect(() => nodeReadExports(graph, "missing")).toThrow("LOGINOM_EXPORT_PLAN_UNAVAILABLE");
  expect(() => nodeReadExports({
    ...graph,
    nodes: [...graph.nodes, { guid: "nested", label: "Подмодель", type: "control.supernode" }],
    links: [...graph.links, { source: "nested", target: "result" }],
  }, "result")).toThrow("LOGINOM_EXPORT_PLAN_UNAVAILABLE");
});

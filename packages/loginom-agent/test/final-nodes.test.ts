import { expect, test } from "bun:test"
import { decodePackageInspection } from "@loginom-ai-agent/loginom-host/package-inspect"
import { finalNodes } from "../src/final-nodes"

const port = (guid: string) => ({ guid, name: "Data", displayName: "Данные" })
const node = (
  label: string,
  kind = "IBGCalcData",
  { out = 1, isExport = false, submodel }: { out?: number; isExport?: boolean; submodel?: object } = {},
) => ({
  guid: label,
  name: "",
  label,
  description: "",
  engineKind: kind,
  engineInterfaces: kind === "unknown" ? [] : [kind],
  isExport,
  inputPorts: [],
  outputPorts: Array.from({ length: out }, (_, index) => port(`${label}-${index}`)),
  serviceInputPorts: [],
  serviceOutputPorts: [],
  settings: {},
  ...(submodel && { submodel }),
})
const link = (from: string, to: string) => ({
  sourceNodeGuid: from,
  sourcePortGuid: `${from}-0`,
  targetNodeGuid: to,
  targetPortGuid: `${to}-in`,
})
/** `links` reads as «Импорт > Фильтр > Итоги». */
const flow = (nodes: object[], links: string[] = [], serviceLinks: string[] = []) => {
  const pairs = (chains: string[]) =>
    chains.flatMap((chain) => {
      const names = chain.split(" > ")
      return names.slice(1).map((name, index) => link(names[index], name))
    })
  return { nodes, serviceNodes: [], links: pairs(links), serviceLinks: pairs(serviceLinks) }
}
// The real reply schema checks the made-up packages.
const inspect = (...flows: object[]) =>
  decodePackageInspection({
    version: "7.4.2",
    path: "/user/Продажи.lgp",
    name: "Продажи",
    isModified: false,
    truncated: false,
    exportsPresent: [],
    modules: flows.map((workflow, index) => ({ id: `m${index}`, name: "", label: `Модуль ${index + 1}`, workflow })),
    stats: {
      moduleCount: 1,
      nodeCount: 0,
      submodelCount: 0,
      linkCount: 0,
      disconnectedNodeGuids: [],
      genericNamedNodeGuids: [],
    },
  })
const labels = (...flows: object[]) => finalNodes(inspect(...flows)).map((item) => item.label)

const imported = node("Импорт", "IBGImportTextFile")
const report = node("Отчёт.xlsx", "IBGExportExcelFile", { out: 0, isExport: true })

test("the table that goes to an export is first, then the ends of the longest chains", () => {
  const nodes = [imported, node("Фильтр"), node("Итоги"), report, node("Качество"), node("Доли"), node("Ранги")]
  expect(
    finalNodes(
      inspect(flow(nodes, ["Импорт > Фильтр > Итоги > Отчёт.xlsx", "Импорт > Качество", "Фильтр > Доли > Ранги"])),
    ),
  ).toEqual([
    { guid: "Итоги", label: "Итоги", module: "Модуль 1", steps: 3, exportedBy: "Отчёт.xlsx", port: 0 },
    { guid: "Ранги", label: "Ранги", module: "Модуль 1", steps: 4 },
    { guid: "Качество", label: "Качество", module: "Модуль 1", steps: 2 },
  ])
})

test("the exported output of a node is named, and every exported output is a result", () => {
  const filter = node("Фильтр", "IBGFilterDataEngine", { out: 2 })
  const second = { ...report, guid: "Отказы.xlsx", label: "Отказы.xlsx" }
  const workflow = flow([imported, filter, report, second], ["Импорт > Фильтр"])
  const from = (port: number, to: string) => ({ ...link("Фильтр", to), sourcePortGuid: `Фильтр-${port}` })
  const base = { guid: "Фильтр", label: "Фильтр", module: "Модуль 1", steps: 2 }
  expect(finalNodes(inspect({ ...workflow, links: [...workflow.links, from(1, "Отказы.xlsx")] }))).toEqual([
    { ...base, exportedBy: "Отказы.xlsx", port: 1 },
  ])
  expect(
    finalNodes(inspect({ ...workflow, links: [...workflow.links, from(1, "Отказы.xlsx"), from(0, "Отчёт.xlsx")] })),
  ).toEqual([
    { ...base, exportedBy: "Отказы.xlsx", port: 1 },
    { ...base, exportedBy: "Отчёт.xlsx", port: 0 },
  ])
})

test("variables, the agent's own checks and connections are not results", () => {
  const nodes = [
    imported,
    node("Итоги"),
    node("В переменные", "IBGDataToVariablesEngine"),
    node("Расчёт переменных", "IBGCalcVariables"),
    node("Проверка: сумма"),
    node("База", "unknown"),
  ]
  const links = ["Импорт > Итоги > В переменные > Расчёт переменных", "Итоги > Проверка: сумма"]
  expect(labels(flow(nodes, links, ["База > Импорт"]))).toEqual(["Итоги"])
})

test("every module has its results", () => {
  const first = flow([imported, node("Очистка")], ["Импорт > Очистка"])
  const second = flow(
    [node("Справочник"), node("План"), node("Факт"), report],
    ["Справочник > План > Факт > Отчёт.xlsx"],
  )
  expect(finalNodes(inspect(first, second)).map((item) => [item.label, item.module])).toEqual([
    ["Факт", "Модуль 2"],
    ["Очистка", "Модуль 1"],
  ])
})

test("a submodel at the end is a result; without a table of its own, the results are inside it", () => {
  const inner = flow(
    [node("Внутри"), node("Свод"), { ...report, guid: "Выгрузка", label: "Выгрузка" }],
    ["Внутри > Свод > Выгрузка"],
  )
  const host = "IBGModelGenericComponentEngine"
  const open = node("Расчёт", host, { submodel: inner })
  expect(labels(flow([imported, open], ["Импорт > Расчёт"]))).toEqual(["Расчёт"])
  const closed = node("Расчёт", host, { submodel: inner, out: 0 })
  expect(finalNodes(inspect(flow([imported, closed], ["Импорт > Расчёт"])))).toEqual([
    { guid: "Свод", label: "Свод", module: "Модуль 1", submodel: "Расчёт", steps: 2, exportedBy: "Выгрузка", port: 0 },
  ])
})

test("a loop of links ends, and a package without tables has no results", () => {
  expect(labels(flow([node("А"), node("Б"), node("В")], ["А > Б > А", "Б > В"]))).toEqual(["В"])
  expect(labels(flow([report]))).toEqual([])
})

test("steps collected into a submodel still count, so the main result stays the main one", () => {
  const nodes = ["Продажи", "Фильтр", "Калькулятор", "Слияние", "Итог"].map((label) => node(label))
  const short = ["Цены", "Отбор", "По городам"].map((label) => node(label))
  const flat = flow([...short, ...nodes], ["Продажи > Фильтр > Калькулятор > Слияние > Итог", "Цены > Отбор > По городам"])
  const block = node("Подготовка продаж", "unknown", {
    submodel: flow(nodes.slice(1, 4), ["Фильтр > Калькулятор > Слияние"]),
  })
  const grouped = flow([...short, nodes[0], block, nodes[4]], ["Продажи > Подготовка продаж > Итог", "Цены > Отбор > По городам"])
  expect(labels(flat)).toEqual(["Итог", "По городам"])
  expect(finalNodes(inspect(grouped))).toEqual(finalNodes(inspect(flat)))
})

import { expect, test } from "bun:test"
import { decodePackageInspection } from "@loginom-ai-agent/loginom-host/package-inspect"
import { blockChains, blockProblems, blockRefusal, looseSteps } from "../src/block-steps"
import { packageInspectTool, packageReviewReportTool, readPackageReviewReport } from "../src/package-review-contract"

const port = (guid: string, name = "DataSet") => ({ guid, name, displayName: name })
const node = (label: string, kind = "IBGCalcData", more: object = {}) => ({
  guid: label,
  name: "",
  label,
  description: "",
  engineKind: kind,
  engineInterfaces: kind === "unknown" ? [] : [kind],
  isExport: false,
  inputPorts: [],
  outputPorts: [port(`${label}-0`)],
  serviceInputPorts: [],
  serviceOutputPorts: [port(`${label}-order`, "SynchronizationOutputPort"), port(`${label}-self`, "ComponentOutputPort")],
  settings: {},
  ...more,
})
const source = (label: string) => node(label, "IBGImportTextFile")
const exported = (label: string) => node(label, "IBGExportTextFile", { isExport: true, outputPorts: [] })
const variables = { guid: "Переменные", name: "", label: "Переменные сценария", description: "", engineKind: "IBGModelVariablesComponent", inputPorts: [], outputPorts: [port("Переменные-0")], settings: {} }
/** `links` reads as «Импорт > Фильтр > Итоги». */
const flow = (nodes: object[], links: string[], ordered: string[] = [], referred: string[] = []) => {
  const pairs = (chains: string[], out = "0") =>
    chains.flatMap((chain) => {
      const names = chain.split(" > ")
      return names.slice(1).map((name, index) => ({
        sourceNodeGuid: names[index],
        sourcePortGuid: `${names[index]}-${out}`,
        targetNodeGuid: name,
        targetPortGuid: `${name}-in-${names[index]}`,
      }))
    })
  return { nodes, serviceNodes: [variables], links: pairs(links), serviceLinks: [...pairs(ordered, "order"), ...pairs(referred, "self")] }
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
    stats: { moduleCount: 1, nodeCount: 0, submodelCount: 0, linkCount: 0, disconnectedNodeGuids: [], genericNamedNodeGuids: [] },
  })
const reference = (label: string) => node(label, "IBGReferenceNodeComponentEngine")
const chains = (...flows: object[]) => blockChains(inspect(...flows)).map((chain) => chain.steps.map((step) => step.label))
const refused = (workflow: object, ...labels: string[]) => blockProblems(inspect(workflow), [{ name: "Блок", guids: labels }]).join("\n")

const service = [
  source("Клиенты"),
  node("↶Сервис", "IBGReferenceNodeComponentEngine", { outputPorts: [port("↶Сервис-0", "Connection")] }),
  node("Ответы", "IBGImportModelComponentEngine"),
  node("Факторы"),
  node("Свод", "IBGCustomUnionDataEngine"),
  node("Решение"),
  node("Реестр"),
]
const answers = ["Клиенты > Ответы > Факторы > Свод > Решение > Реестр", "↶Сервис > Ответы", "Клиенты > Свод", "Переменные > Решение"]

test("a package with a connection to a service has steps to gather, without its sources and its result", () => {
  expect(chains(flow(service, answers))).toEqual([["Факторы", "Свод", "Решение"]])
  expect(refused(flow(service, answers), "Факторы", "Свод")).toBe("")
})

test("one step between a source and a result, or none, is nothing to gather", () => {
  expect(chains(flow([source("Продажи"), node("Фильтр"), node("Итог")], ["Продажи > Фильтр > Итог"]))).toEqual([])
  expect(chains(flow([source("Продажи"), exported("Файл")], ["Продажи > Файл"]))).toEqual([])
  // Two steps that no link joins are two chains of one.
  expect(chains(flow([source("A"), source("B"), node("a1"), node("b1"), node("a2"), node("b2")], ["A > a1 > a2", "B > b1 > b2"]))).toEqual([])
})

test("what a submodel never takes parts the chains, and each module has its own", () => {
  const inner = flow([node("внутри 1"), node("внутри 2"), node("внутри 3")], ["внутри 1 > внутри 2 > внутри 3"])
  const nodes = [
    source("Продажи"), node("a"), node("b"), node("Готовая", "IBGModelGenericComponentEngine", { submodel: inner }),
    node("c"), node("d"), node("Скрипт", "IBGSQLScriptEngine"), node("e"), node("Итог"),
  ]
  const long = flow(nodes, ["Продажи > a > b > Готовая > c > d > Скрипт > e > Итог"])
  expect(chains(long)).toEqual([["a", "b"], ["c", "d"]])
  expect(blockChains(inspect(long, flow(service, answers))).map((chain) => chain.module)).toEqual(["Модуль 1", "Модуль 1", "Модуль 2"])
  expect(refused(long, "внутри 1", "внутри 2")).toContain("not on the main diagram")
  expect(refused(long, "b", "Готовая")).toContain("«Готовая»")
  expect(refused(long, "d", "Скрипт")).toContain("«Скрипт»")
})

test("a step that a reference points at can be gathered, the reference itself and what runs another node stay", () => {
  const nodes = [source("Продажи"), node("a"), node("b"), node("c"), node("d"), reference("Ссылка"), node("Выполнение"), node("e"), node("Итог")]
  const pointing = flow(nodes, ["Продажи > a > b > c > d > Итог", "Ссылка > e > Итог", "Продажи > Выполнение > Итог"], [], ["b > Ссылка", "a > Выполнение"])
  expect(chains(pointing)).toEqual([["a", "b", "c", "d"]])
  expect(refused(pointing, "a", "b")).toBe("")
  expect(refused(pointing, "a", "Выполнение")).toContain("«Выполнение» stays outside")
  // The block would wait for the reference, and the reference for the block.
  const trap = flow(nodes.slice(0, 6).concat(node("Итог")), ["Продажи > a > b > d > Итог", "Ссылка > d"], [], ["a > Ссылка"])
  expect(refused(trap, "b", "d")).toBe("")
  expect(refused(trap, "a", "b", "d")).toContain("«Ссылка» points at its step and feeds it")
})

test("a block that Loginom would not gather is named before the person sees it", () => {
  const steps = [source("Продажи"), node("a"), node("b"), node("c"), node("Итог")]
  const chain = flow(steps, ["Продажи > a > b > c > Итог"])
  expect(refused(chain, "a", "b")).toBe("")
  expect(refused(chain, "a", "c")).toContain("«b» stands between")
  expect(refused(chain, "c", "Итог")).toContain("«Итог»")
  // An execution order, and a connection, cannot cross the border of a submodel.
  const ordered = flow(steps, ["Продажи > a > b > c > Итог"], ["Продажи > c"])
  expect(refused(ordered, "b", "c")).toContain("«Продажи» → «c»")
  expect(refused(ordered, "a", "b")).toBe("")
  expect(refused(flow(service, answers), "Ответы", "Факторы")).toContain("«Ответы» stays outside")
  expect(refused(flow(service, answers), "↶Сервис", "Ответы")).toContain("«↶Сервис», «Ответы» stays outside")

  const wide = Array.from({ length: 9 }, (_, index) => source(`Файл ${index}`))
  const many = flow([...wide, node("a"), node("b"), node("Итог")], [...wide.map((item) => `${item.label} > a`), "a > b > Итог"])
  expect(refused(many, "a", "b")).toContain("more than 8")
})

test("a review without blocks comes back once, when the diagram has steps to gather", () => {
  const inspection = inspect(flow(service, answers))
  const tool = (name: string, state: object) => ({ type: "assistant" as const, content: [{ type: "tool" as const, name, state: { status: "completed", ...state } }] })
  const read = (path = inspection.path) =>
    tool(packageInspectTool, { content: [{ type: "text", text: JSON.stringify({ finalNodes: [], ...inspection, path }) }] })
  const report = (...blocks: [name: string, ...labels: string[]][]) =>
    readPackageReviewReport({
      version: 1,
      packagePath: inspection.path,
      packageName: "Продажи",
      summary: "Прочитаны все узлы.",
      inspectedIn: "headless-browser",
      exportsPresent: [],
      findings: blocks.length
        ? [{
            id: "group-blocks", category: "structure", kind: "note", group: "reading", severity: "low", title: "Собрать шаги в блоки",
            evidence: blocks.map(([name, ...labels]) => `${name} ← ${labels.join(", ")}`).join("\n"),
            nodes: blocks.flatMap(([, ...labels]) => labels.map((label) => ({ label, guid: label.toUpperCase(), module: "Модуль 1" }))),
            approaches: [{ id: "blocks", label: "Собрать шаги в блоки", description: "Формулы и связи не изменятся." }],
          }]
        : [],
    })!
  const told = blockRefusal([read()], report())
  expect(told).toContain("«Факторы», «Свод», «Решение»")
  // The second word is the model's: no two of these steps may give one result to name.
  const back = tool(packageReviewReportTool, { status: "error", error: { message: told! } })
  expect(blockRefusal([read(), back], report())).toBeUndefined()
  // Another refusal does not count, and a new inspection asks anew.
  expect(blockRefusal([read(), tool(packageReviewReportTool, { status: "error", error: { message: "Duplicate" } })], report())).toBe(told!)
  expect(blockRefusal([read(), back, read()], report())).toBe(told!)

  expect(blockRefusal([read()], report(["Оценка риска", "Факторы", "Свод"]))).toBeUndefined()
  expect(blockRefusal([read()], report(["Оценка риска", "Факторы", "Решение"]))).toContain("«Свод» stands between")
  expect(blockRefusal([read()], report(["Итог", "Решение", "Реестр"]))).toContain("«Реестр» stays outside")
  // Nothing is known of a package that was not inspected here.
  expect(blockRefusal([read("/user/Другой.lgp")], report())).toBeUndefined()
  expect(blockRefusal([], report())).toBeUndefined()
})

const call = (name: string, input: object, state: object = {}) =>
  ({ type: "tool", id: `call_${name}`, name, state: { status: "completed", input, content: [], ...state } }) as Parameters<typeof looseSteps>[0][number]
const settled = (operationId: string, more: object = {}) => ({ metadata: { loginom: { v: 1, operationId, state: "settled", status: "SUCCEEDED", ...more } } })
const opened = call("loginom_dock_prepare", { intent: "open_package", package_path: "/user/Продажи.lgp" })
const looked = (...flows: object[]) =>
  call(packageInspectTool, { path: "/user/Продажи.lgp" }, { content: [{ type: "text", text: JSON.stringify({ finalNodes: [], blockSteps: [], ...inspect(...flows) }) }] })
const gather = (id: string, ...nodes: string[]) => call("loginom_dock_node_group", { operation_id: id, nodes: nodes.map((node_id) => ({ node_id })), label: id }, settled(id))
const steps = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `шаг ${from + index}`)
const long = (more: object[] = [], links: string[] = []) =>
  flow([source("Продажи"), ...steps(1, 12).map((label) => node(label)), node("Итог"), ...more], [["Продажи", ...steps(1, 12), "Итог"].join(" > "), ...links])
const left = (...calls: Parameters<typeof looseSteps>[0]) => {
  const found = looseSteps(calls)
  return found && { gathered: found.gathered, chains: found.chains.map((chain) => chain.map((step) => step.label)) }
}

test("a request to gather an opened package is not done while a real part of its steps is outside", () => {
  const blocks = [gather("a", "шаг 3", "шаг 4"), gather("b", "шаг 5", "шаг 6")]
  expect(left(opened, looked(long()), ...blocks)).toEqual({ gathered: 4, chains: [["шаг 1", "шаг 2"], steps(7, 12)] })
  // The package read again after that has the submodels, the steps outside are the same.
  expect(left(opened, looked(long()), ...blocks, looked(flow([source("Продажи"), node("Итог")], ["Продажи > Итог"])))?.gathered).toBe(4)
  expect(left(opened, looked(long()), gather("a", ...steps(1, 7)))).toBeUndefined()
  // Without the diagram, or with one that does not have these steps, nobody knows what is left.
  expect(left(opened, ...blocks)).toBeUndefined()
  expect(left(opened, looked(flow(service, answers)), ...blocks)).toBeUndefined()
  // Nobody asked to gather anything here.
  expect(left(opened, looked(long()))).toBeUndefined()
})

test("many steps added to an opened package without submodels are offered, and only they", () => {
  const added = (id: string, from: string, kind = "new") =>
    call(
      "loginom_dock_node_apply",
      { operation_id: `op-${id}`, target: { kind, type: "transform.calculator", label: id }, inputs: [{ source: { node_id: from }, output: 0, input: 0 }] },
      settled(`op-${id}`, { stepNode: { document_id: "d", workflow_id: "w", node_id: id } }),
    )
  // «шаг 12» is of the package: its settings were changed on the way.
  const chain = (count: number) => [added("шаг 12", "шаг 11", "existing"), ...Array.from({ length: count }, (_, index) => added(`новый ${index + 1}`, index ? `новый ${index}` : "шаг 12"))]
  const fresh = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `новый ${from + index}`)
  expect(left(opened, looked(long()), ...chain(10))).toEqual({ gathered: 0, chains: [fresh(1, 9)] })
  expect(left(opened, looked(long()), ...chain(9))).toBeUndefined()
  // A package with submodels is arranged already, and one that nobody inspected may be.
  const arranged = long([node("Готовая", "IBGModelGenericComponentEngine", { submodel: flow([], []) })], ["шаг 12 > Готовая"])
  expect(left(opened, looked(arranged), ...chain(10))).toBeUndefined()
  expect(left(opened, ...chain(10))).toBeUndefined()
  // What is left after the first blocks is still only what was added here, whatever a later reading shows.
  expect(left(opened, looked(long()), ...chain(10), looked(long(fresh(1, 10).map((label) => node(label)))), gather("a", "новый 1", "новый 2")))
    .toEqual({ gathered: 2, chains: [fresh(3, 9)] })
})

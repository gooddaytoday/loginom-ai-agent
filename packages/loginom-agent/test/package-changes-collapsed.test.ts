import { expect, test } from "bun:test"
import ru, { dict } from "../../gui-plugins/src/loginom-gui/i18n/ru"
import { overlayWorkflows, schemaNodeChanges } from "../../gui-plugins/src/loginom-gui/compare-schemas"
import { collapsedNodes } from "../../gui-plugins/src/loginom-gui/collapsed-nodes"
import { decodePackageChanges, nodeRows, packageChangeDiagram } from "../../gui-plugins/src/loginom-gui/package-changes-data"
import { Option } from "effect"
import { guid, packageFile, step, submodel, workflow } from "./fixture/collapsed-package"
import { publishPackagePair } from "./fixture/package-review"

async function compared(before: string, after: string) {
  const reply = await publishPackagePair(await packageFile(before), await packageFile(after), "ses_sales", "msg_save")

  return Option.getOrThrow(decodePackageChanges(reply.metadata)).loginomPackageChanges
}

const copy: Partial<Record<string, string>> = { ...dict, ...ru }

const read = (changes: Parameters<typeof nodeRows>[0]) => nodeRows(changes, (key, params) =>
  (copy[key] ?? key).replace(/{{(\w+)}}/g, (_, name: string) => params?.[name] ?? ""))

const flat = workflow(
  [step("Продажи"), step("Сумма"), step("Отбор"), step("Группы"), step("Итог")],
  ["Продажи → Сумма", "Сумма → Отбор", "Отбор → Группы", "Отбор → Итог"],
)

test("steps collapsed into a submodel are one row, whatever links Loginom rerouted for it", async () => {
  const rows = read(await compared(flat, workflow(
    [step("Продажи"), submodel("Подготовка продаж", { in: ["p"], out: ["q"] }, [step("Сумма"), step("Отбор", { x: 40 })],
      ["Вход.p → Сумма", "Сумма → Отбор", "Отбор → Выход.q"]), step("Группы"), step("Итог")],
    ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы", "Подготовка продаж.q → Итог"],
  )))

  expect(rows).toMatchObject([{ guid: guid("Подготовка продаж"), label: "Подготовка продаж", kind: "added", steps: 2 }])
  expect(rows[0]?.facts.map(({ label, after }) => [label, after])).toEqual([
    ["Имя", "Подготовка продаж"], ["Шаги", "Сумма, Отбор"], ["Вход «p»", "← «Продажи»"], ["Выход «q»", "→ «Группы», «Итог»"],
  ])
})

const chain = (names: Parameters<typeof step>[0][], links: string[]) => workflow(names.map((name) => step(name)), links)

/** «Сумма» and «Отбор» of the flat package, collapsed between «Продажи» and the two totals. */
const collapsed = (steps: string[], own: string[], outer: string[] = [], links = ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы", "Подготовка продаж.q → Итог"]) =>
  workflow([step("Продажи"), submodel("Подготовка продаж", { in: ["p"], out: ["q"] }, steps, own), step("Группы"), step("Итог"), ...outer], links)

const inside = ["Вход.p → Сумма", "Сумма → Отбор", "Отбор → Выход.q"]

const seen = (rows: ReturnType<typeof read>) => rows.map(({ label, kind, steps, reasons }) =>
  [label, steps ?? kind, ...reasons.map((reason) => reason.kind)])

test("two blocks of one save are two rows, also where one feeds the other", async () => {
  const rows = read(await compared(
    chain(["Продажи", "Сумма", "Отбор", "Группы", "Итог"], ["Продажи → Сумма", "Сумма → Отбор", "Отбор → Группы", "Группы → Итог"]),
    workflow([
      step("Продажи"),
      submodel("Подготовка продаж", { in: ["p"], out: ["q"] }, [step("Сумма"), step("Отбор")], inside),
      submodel("Расчёт", { in: ["r"], out: ["s"] }, [step("Группы")], ["Вход.r → Группы", "Группы → Выход.s"]),
      step("Итог"),
    ], ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Расчёт.r", "Расчёт.s → Итог"]),
  ))

  expect(seen(rows)).toEqual([["Подготовка продаж", 2], ["Расчёт", 1]])
})

test("the scenario variables reach a collapsed step through a port", async () => {
  const rows = read(await compared(
    chain(["Продажи", "Сумма"], ["Переменные.user → Продажи.vars", "Продажи → Сумма"]),
    workflow([submodel("Подготовка продаж", { in: ["v"], out: ["q"] }, [step("Продажи")], ["Вход.v → Продажи.vars", "Продажи → Выход.q"]), step("Сумма")],
      ["Переменные.user → Подготовка продаж.v", "Подготовка продаж.q → Сумма"]),
  ))

  expect(seen(rows)).toEqual([["Подготовка продаж", 1]])
})

test("a real edit of a collapsed step stays a row, without the links that only changed their way", async () => {
  const rows = read(await compared(flat, collapsed([step("Сумма", { formula: "a * 2" }), step("Отбор")], inside)))

  expect(seen(rows)).toEqual([["Подготовка продаж", 2], ["Сумма", "changed", "configured"]])
  expect(rows[1]?.facts.filter((fact) => !fact.same)).toEqual([{ label: "Формула «Value»", before: "a", after: "a * 2", same: false }])
})

test("a new step inside the block and a new one outside of it are rows of their own", async () => {
  const rows = read(await compared(flat, collapsed(
    [step("Сумма"), step("Отбор"), step("Проверка")], [...inside, "Отбор → Проверка"], [step("Расчёт")],
    ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы", "Подготовка продаж.q → Итог", "Итог → Расчёт"],
  )))

  expect(seen(rows)).toEqual([
    ["Подготовка продаж", 2], ["Проверка", "added"], ["Расчёт", "added"], ["Отбор", "changed", "links"], ["Итог", "changed", "links"],
  ])
})

test("a new step fed through the border shows its connection from end to end", async () => {
  const rows = read(await compared(flat, collapsed([step("Сумма"), step("Отбор"), step("Проверка")], [...inside, "Вход.p → Проверка"])))

  expect(seen(rows)).toEqual([
    ["Подготовка продаж", 2], ["Проверка", "added"], ["Входной узел", "added"], ["Продажи", "changed", "links"],
  ])
})

test.each([
  ["inside", collapsed([step("Сумма"), step("Отбор")], ["Вход.p → Сумма", "Отбор → Выход.q"]), ["Сумма", "Отбор"]],
  ["at the border, on the outer side", collapsed([step("Сумма"), step("Отбор")], inside, [], ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы"]), ["Отбор", "Итог"]],
  ["at the border, on the inner side", collapsed([step("Сумма"), step("Отбор")], ["Сумма → Отбор", "Отбор → Выход.q"]), ["Продажи", "Сумма"]],
])("a link lost %s is still shown", async (_, after, ends) => {
  const rows = read(await compared(flat, after))

  expect(seen(rows)[0]).toEqual(["Подготовка продаж", 2])
  expect(seen(rows).slice(1).toSorted()).toEqual(ends.map((label) => [label, "changed", "links"]).toSorted())
})

test("a submodel built of new nodes alone is listed as before", async () => {
  const rows = read(await compared(
    chain(["Продажи"], []),
    workflow([step("Продажи"), submodel("Подготовка продаж", { in: ["p"] }, [step("Сумма")], ["Вход.p → Сумма"])], ["Продажи → Подготовка продаж.p"]),
  ))

  expect(seen(rows)).toEqual([
    ["Подготовка продаж", "added"], ["Сумма", "added"], ["Переменные сценария", "added"], ["Входной узел", "added"], ["Выходной узел", "added"],
    ["Продажи", "changed", "links"],
  ])
})

test("a comparison that has no diagrams does not claim a collapse", async () => {
  const { schemaPair: _pair, ...changes } = await compared(flat, collapsed([step("Сумма"), step("Отбор")], inside))

  expect(read(changes).every((row) => row.steps === undefined)).toBe(true)
  expect(seen(read(changes))).toContainEqual(["Сумма", "changed", "links"])
})

/** The diagram with changes: its top nodes and the mark of each node that has one. */
function drawn(changes: Awaited<ReturnType<typeof compared>>) {
  const pair = packageChangeDiagram(changes)

  if (!pair) throw Error("Expected a pair of diagrams")
  const [top] = overlayWorkflows(pair.before.workflows, pair.after.workflows, collapsedNodes(pair).previous)

  return { top: top?.nodes.map((node) => node.label), marks: [...schemaNodeChanges(pair).values()].map(({ label, kind }) => [label, kind]) }
}

test("the diagram neither keeps collapsed steps as removed nor marks what only changed its way", async () => {
  const changes = await compared(flat, collapsed([step("Сумма"), step("Отбор", { x: 40 })], inside))

  expect(drawn(changes)).toEqual({
    top: ["Продажи", "Подготовка продаж", "Группы", "Итог"],
    marks: [["Подготовка продаж", "added"]],
  })
})

test("a removed node is not taken for a collapsed one when its GUID is found in two submodels", async () => {
  const twin = (name: Parameters<typeof submodel>[0]) => submodel(name, {}, [step("Сумма")], [])
  const changes = await compared(chain(["Продажи", "Сумма"], []), workflow([step("Продажи"), twin("Подготовка продаж"), twin("Расчёт")], []))

  expect(drawn(changes).top).toEqual(["Продажи", "Подготовка продаж", "Расчёт", "Сумма"])
  expect(read(changes)).toContainEqual(expect.objectContaining({ label: "Сумма", kind: "removed" }))
  expect(read(changes).every((row) => row.steps === undefined)).toBe(true)
})

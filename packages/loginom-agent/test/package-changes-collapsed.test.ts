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

const services = ["Входной узел", "Выходной узел", "Переменные сценария"]

const reversed = { added: "removed", removed: "added", changed: "changed" } as const

const told = (changes: Parameters<typeof nodeRows>[0]) =>
  read(changes).map(({ label, kind, steps, reasons }) => ({ label, kind, steps, reasons: reasons.map((reason) => reason.kind) }))

/** Compares a package with its collapsed copy. The same two the other way round are an expansion: the card must tell it as a mirror. */
async function collapse(before: string, after: string) {
  const [changes, expansion] = await Promise.all([compared(before, after), compared(after, before)])
  const rows = told(changes)
  const block = rows.some((row) => row.steps)

  // The boundary nodes and the variables go with an expanded submodel, so no row names them.
  const mirrored = rows.filter((row) => !block || !services.includes(row.label)).map((row) => ({ ...row, kind: reversed[row.kind] }))
  const order = (row: { label: string; kind: string }) => row.label + row.kind
  expect(told(expansion).toSorted((a, b) => order(a).localeCompare(order(b)))).toEqual(mirrored.toSorted((a, b) => order(a).localeCompare(order(b))))

  return changes
}

const flat = workflow(
  [step("Продажи"), step("Сумма"), step("Отбор"), step("Группы"), step("Итог")],
  ["Продажи → Сумма", "Сумма → Отбор", "Отбор → Группы", "Отбор → Итог"],
)

test("steps collapsed into a submodel are one row, whatever links Loginom rerouted for it", async () => {
  const rows = read(await collapse(flat, workflow(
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
  const rows = read(await collapse(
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
  const rows = read(await collapse(
    chain(["Продажи", "Сумма"], ["Переменные.user → Продажи.vars", "Продажи → Сумма"]),
    workflow([submodel("Подготовка продаж", { in: ["v"], out: ["q"] }, [step("Продажи")], ["Вход.v → Продажи.vars", "Продажи → Выход.q"]), step("Сумма")],
      ["Переменные.user → Подготовка продаж.v", "Подготовка продаж.q → Сумма"]),
  ))

  expect(seen(rows)).toEqual([["Подготовка продаж", 1]])
})

test("a real edit of a collapsed step stays a row, without the links that only changed their way", async () => {
  const rows = read(await collapse(flat, collapsed([step("Сумма", { formula: "a * 2" }), step("Отбор")], inside)))

  expect(seen(rows)).toEqual([["Подготовка продаж", 2], ["Сумма", "changed", "configured"]])
  expect(rows[1]?.facts.filter((fact) => !fact.same)).toEqual([{ label: "Формула «Value»", before: "a", after: "a * 2", same: false }])
})

test("a new step inside the block and a new one outside of it are rows of their own", async () => {
  const rows = read(await collapse(flat, collapsed(
    [step("Сумма"), step("Отбор"), step("Проверка")], [...inside, "Отбор → Проверка"], [step("Расчёт")],
    ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы", "Подготовка продаж.q → Итог", "Итог → Расчёт"],
  )))

  expect(seen(rows)).toEqual([
    ["Подготовка продаж", 2], ["Проверка", "added"], ["Расчёт", "added"], ["Отбор", "changed", "links"], ["Итог", "changed", "links"],
  ])
})

test("a new step fed through the border shows its connection from end to end", async () => {
  const rows = read(await collapse(flat, collapsed([step("Сумма"), step("Отбор"), step("Проверка")], [...inside, "Вход.p → Проверка"])))

  expect(seen(rows)).toEqual([
    ["Подготовка продаж", 2], ["Проверка", "added"], ["Входной узел", "added"], ["Продажи", "changed", "links"],
  ])
})

test.each([
  ["inside", collapsed([step("Сумма"), step("Отбор")], ["Вход.p → Сумма", "Отбор → Выход.q"]), ["Сумма", "Отбор"]],
  ["at the border, on the outer side", collapsed([step("Сумма"), step("Отбор")], inside, [], ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы"]), ["Отбор", "Итог"]],
  ["at the border, on the inner side", collapsed([step("Сумма"), step("Отбор")], ["Сумма → Отбор", "Отбор → Выход.q"]), ["Продажи", "Сумма"]],
])("a link lost %s is still shown", async (_, after, ends) => {
  const rows = read(await collapse(flat, after))

  expect(seen(rows)[0]).toEqual(["Подготовка продаж", 2])
  expect(seen(rows).slice(1).toSorted()).toEqual(ends.map((label) => [label, "changed", "links"]).toSorted())
})

test("a submodel built of new nodes alone is listed as before", async () => {
  const rows = read(await collapse(
    chain(["Продажи"], []),
    workflow([step("Продажи"), submodel("Подготовка продаж", { in: ["p"] }, [step("Сумма")], ["Вход.p → Сумма"])], ["Продажи → Подготовка продаж.p"]),
  ))

  expect(seen(rows)).toEqual([
    ["Подготовка продаж", "added"], ["Сумма", "added"], ["Переменные сценария", "added"], ["Входной узел", "added"], ["Выходной узел", "added"],
    ["Продажи", "changed", "links"],
  ])
})

test("a comparison that has no diagrams does not claim a collapse", async () => {
  const { schemaPair: _pair, ...changes } = await collapse(flat, collapsed([step("Сумма"), step("Отбор")], inside))

  expect(read(changes).every((row) => row.steps === undefined)).toBe(true)
  expect(seen(read(changes))).toContainEqual(["Сумма", "changed", "links"])
})

/** The diagram with changes: its nodes, the links it keeps from before the save and the mark of each node that has one. */
function drawn(changes: Awaited<ReturnType<typeof compared>>) {
  const pair = packageChangeDiagram(changes)

  if (!pair) throw Error("Expected a pair of diagrams")
  const [top] = overlayWorkflows(pair.before.workflows, pair.after.workflows, collapsedNodes(pair))
  const inside = (workflow: typeof top): [string, string[]][] => workflow.submodels.flatMap((model) =>
    [[model.label, model.nodes.map((node) => node.label)] satisfies [string, string[]], ...inside(model)])

  const label = (guid: string | null) => top.nodes.find((node) => node.guid === guid)?.label
  const current = new Set(pair.after.workflows[0].links.map((link) => JSON.stringify(link)))

  return {
    top: top.nodes.map((node) => node.label),
    lost: top.links.filter((link) => !current.has(JSON.stringify(link))).map((link) => `${label(link.source.node_guid)} → ${label(link.target.node_guid)}`),
    inside: Object.fromEntries(inside(top)),
    marks: [...schemaNodeChanges(pair).values()].map(({ label, kind }) => [label, kind]),
  }
}

test("the diagram neither keeps collapsed steps as removed nor marks what only changed its way", async () => {
  const changes = await collapse(flat, collapsed([step("Сумма"), step("Отбор", { x: 40 })], inside))

  expect(drawn(changes)).toEqual({
    top: ["Продажи", "Подготовка продаж", "Группы", "Итог"],
    lost: [],
    inside: { "Подготовка продаж": ["Сумма", "Отбор"] },
    marks: [["Подготовка продаж", "added"]],
  })
})

test("a removed node is not taken for a collapsed one when its GUID is found in two submodels", async () => {
  const twin = (name: Parameters<typeof submodel>[0]) => submodel(name, {}, [step("Сумма")], [])
  const changes = await collapse(chain(["Продажи", "Сумма"], []), workflow([step("Продажи"), twin("Подготовка продаж"), twin("Расчёт")], []))

  expect(drawn(changes).top).toEqual(["Продажи", "Подготовка продаж", "Расчёт", "Сумма"])
  expect(read(changes)).toContainEqual(expect.objectContaining({ label: "Сумма", kind: "removed" }))
  expect(read(changes).every((row) => row.steps === undefined)).toBe(true)
})

/** The package of `collapsed` as it was before Loginom expanded «Подготовка продаж». */
const grouped = collapsed([step("Сумма"), step("Отбор")], inside)

const expanded = (links: string[], sum?: Parameters<typeof step>[1]) =>
  workflow([step("Продажи"), step("Сумма", sum), step("Отбор", { x: 40 }), step("Группы"), step("Итог")], links)

const direct = ["Продажи → Сумма", "Сумма → Отбор", "Отбор → Группы", "Отбор → Итог"]

const differing = (row: ReturnType<typeof read>[number] | undefined) => row?.facts.filter((fact) => !fact.same)

test("steps taken out of a submodel are one row, whatever links Loginom rerouted for it", async () => {
  const rows = read(await compared(grouped, expanded(direct)))

  expect(rows).toMatchObject([{ guid: guid("Подготовка продаж"), label: "Подготовка продаж", kind: "removed", steps: 2 }])
  expect(rows[0]?.facts.map(({ label, before, after }) => [label, before, after])).toEqual([
    ["Имя", "Подготовка продаж", undefined], ["Шаги", "Сумма, Отбор", undefined],
    ["Вход «p»", "← «Продажи»", undefined], ["Выход «q»", "→ «Группы», «Итог»", undefined],
  ])
})

test("a real edit of an expanded step stays a row that names its direct neighbours", async () => {
  const rows = read(await compared(grouped, expanded(direct, { formula: "a * 2" })))

  expect(seen(rows)).toEqual([["Сумма", "changed", "configured"], ["Подготовка продаж", 2]])
  expect(differing(rows[0])).toEqual([{ label: "Формула «Value»", before: "a", after: "a * 2", same: false }])
  expect(rows[0]?.facts.filter((fact) => fact.same).map(({ label, after }) => [label, after])).toEqual([
    ["Вход «in»", "← «Продажи»"], ["Выход «out»", "→ «Отбор»"],
  ])
})

test.each([
  ["inside", ["Продажи → Сумма", "Отбор → Группы", "Отбор → Итог"], ["Сумма", "Отбор"]],
  ["at the output border", ["Продажи → Сумма", "Сумма → Отбор", "Отбор → Группы"], ["Отбор", "Итог"]],
  ["at the input border", ["Сумма → Отбор", "Отбор → Группы", "Отбор → Итог"], ["Продажи", "Сумма"]],
])("a link lost %s by an expansion is shown on both its ends", async (_, links, ends) => {
  const rows = read(await compared(grouped, expanded(links)))

  expect(seen(rows)[0]).toEqual(["Подготовка продаж", 2])
  expect(seen(rows).slice(1).toSorted()).toEqual(ends.map((label) => [label, "changed", "links"]).toSorted())
  expect(rows.slice(1).every((row) => differing(row)?.length === 1)).toBe(true)
})

test("an output of the submodel that nobody read is not a lost link", async () => {
  const own = [...inside, "Сумма → Выход.unread"]
  const before = workflow([step("Продажи"), submodel("Подготовка продаж", { in: ["p"], out: ["q", "unread"] }, [step("Сумма"), step("Отбор")], own), step("Группы")],
    ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы"])

  expect(seen(read(await compared(before, chain(["Продажи", "Сумма", "Отбор", "Группы"], direct.slice(0, 3)))))).toEqual([["Подготовка продаж", 2]])
})

test("a step deleted in the same save is not among the ones taken out", async () => {
  const rows = read(await compared(grouped, chain(["Продажи", "Отбор", "Группы", "Итог"], ["Продажи → Отбор", ...direct.slice(2)])))

  expect(seen(rows)[0]).toEqual(["Подготовка продаж", 1])
  expect(seen(rows).slice(1).toSorted()).toEqual([["Отбор", "changed", "links"], ["Продажи", "changed", "links"], ["Сумма", "removed"]])
})

/** «Сумма» and «Отбор» in a submodel of another name, with ports of its own. */
const regrouped = (sum?: Parameters<typeof step>[1], links = ["Вход.r → Сумма", "Сумма → Отбор", "Отбор → Выход.s"]) =>
  workflow([step("Продажи"), submodel("Расчёт", { in: ["r"], out: ["s"] }, [step("Сумма", sum), step("Отбор")], links), step("Группы"), step("Итог")],
    ["Продажи → Расчёт.r", "Расчёт.s → Группы", "Расчёт.s → Итог"])

test("steps that moved from one submodel to another are a row for each of the two", async () => {
  expect(seen(read(await compared(grouped, regrouped())))).toEqual([["Расчёт", 2], ["Подготовка продаж", 2]])

  const edited = read(await compared(grouped, regrouped({ formula: "a * 2" })))
  expect(seen(edited)).toEqual([["Расчёт", 2], ["Сумма", "changed", "configured"], ["Подготовка продаж", 2]])
  expect(edited[1]?.facts.filter((fact) => fact.same).map(({ label, after }) => [label, after])).toEqual([
    ["Вход «in»", "← «Продажи»"], ["Выход «out»", "→ «Отбор»"],
  ])

  const cut = read(await compared(grouped, regrouped({}, ["Вход.r → Сумма", "Отбор → Выход.s"])))
  expect(seen(cut).toSorted()).toEqual([["Отбор", "changed", "links"], ["Подготовка продаж", 2], ["Расчёт", 2], ["Сумма", "changed", "links"]])
})

/** «Расчёт» with «Сумма» and «Проверка» inside «Подготовка продаж». */
const within = (steps: string[], links: string[]) => submodel("Расчёт", { in: ["r"], out: ["s"] }, steps, links)

const nested = workflow([
  step("Продажи"),
  submodel("Подготовка продаж", { in: ["p"], out: ["q"] },
    [within([step("Сумма"), step("Проверка")], ["Вход.r → Сумма", "Сумма → Проверка", "Сумма → Выход.s"]), step("Отбор")],
    ["Вход.p → Расчёт.r", "Расчёт.s → Отбор", "Отбор → Выход.q"]),
  step("Группы"),
], ["Продажи → Подготовка продаж.p", "Подготовка продаж.q → Группы"])

test("a submodel taken out with the other steps keeps its own ones", async () => {
  const links = ["Продажи → Расчёт.r", "Расчёт.s → Отбор", "Отбор → Группы"]
  const after = (steps: string[], own: string[]) => workflow([step("Продажи"), within(steps, own), step("Отбор"), step("Группы")], links)
  const intact = await compared(nested, after([step("Сумма"), step("Проверка")], ["Вход.r → Сумма", "Сумма → Проверка", "Сумма → Выход.s"]))
  const cut = await compared(nested, after([step("Сумма")], ["Вход.r → Сумма", "Сумма → Выход.s"]))

  expect(seen(read(intact))).toEqual([["Подготовка продаж", 2]])
  expect(drawn(intact)).toEqual({
    top: ["Продажи", "Расчёт", "Отбор", "Группы", "Подготовка продаж"],
    lost: [],
    inside: { Расчёт: ["Сумма", "Проверка"] },
    marks: [["Подготовка продаж", "removed"]],
  })
  expect(seen(read(cut)).toSorted()).toEqual([["Подготовка продаж", 2], ["Проверка", "removed"], ["Сумма", "changed", "links"]])
  expect(drawn(cut).inside).toEqual({ Расчёт: ["Сумма", "Проверка"] })
  expect(drawn(cut).marks).toContainEqual(["Проверка", "removed"])
})

test("two submodels, one inside the other, are both expanded at once", async () => {
  const rows = read(await compared(nested, chain(["Продажи", "Сумма", "Проверка", "Отбор", "Группы"],
    ["Продажи → Сумма", "Сумма → Проверка", "Сумма → Отбор", "Отбор → Группы"])))

  expect(seen(rows).toSorted()).toEqual([["Подготовка продаж", 3], ["Расчёт", 2]])
})

test("the diagram neither marks expanded steps as new nor keeps their copies in the submodel that is gone", async () => {
  expect(drawn(await compared(grouped, expanded(direct)))).toEqual({
    top: ["Продажи", "Сумма", "Отбор", "Группы", "Итог", "Подготовка продаж"],
    lost: [],
    inside: {},
    marks: [["Подготовка продаж", "removed"]],
  })

  const deleted = await compared(grouped, chain(["Продажи", "Отбор", "Группы", "Итог"], ["Продажи → Отбор", ...direct.slice(2)]))
  expect(drawn(deleted).inside).toEqual({ "Подготовка продаж": ["Сумма"] })

  // Only a link that was really lost is still drawn to the submodel.
  expect(drawn(await compared(grouped, expanded(direct.slice(0, 3)))).lost).toEqual(["Подготовка продаж → Итог"])
})

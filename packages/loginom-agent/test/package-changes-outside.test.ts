import { expect, test } from "bun:test"
import en from "../../gui-plugins/src/loginom-gui/i18n/en"
import ru, { dict } from "../../gui-plugins/src/loginom-gui/i18n/ru"
import { schemaNodeChanges } from "../../gui-plugins/src/loginom-gui/compare-schemas"
import { decodePackageChanges, nodeRows, packageChangeDiagram, type PackageChanges } from "../../gui-plugins/src/loginom-gui/package-changes-data"
import { projectPackageReview } from "@loginom-ai-agent/loginom-host/package-review-project"
import { Option } from "effect"
import { guid, packageFile, step, submodel, workflow } from "./fixture/collapsed-package"
import { publishPackagePair } from "./fixture/package-review"

async function compared(before: string, after: string) {
  const reply = await publishPackagePair(await packageFile(before), await packageFile(after), "ses_sales", "msg_save")

  return Option.getOrThrow(decodePackageChanges(reply.metadata)).loginomPackageChanges
}

const languages: Record<"ru" | "en", Partial<Record<string, string>>> = { ru: { ...dict, ...ru }, en }

const read = (changes: PackageChanges, language: "ru" | "en" = "ru") => nodeRows(changes, (key, params) =>
  (languages[language][key] ?? key).replace(/{{(\w+)}}/g, (_, name: string) => params?.[name] ?? ""), language)

const steps = [step("Продажи"), step("Сумма")]

const connected = (...sources: string[]) => workflow(steps, ["Продажи → Сумма", ...sources.map((source) => `${source} → Продажи.in`)])

test("a new outside link is told in words at the step that it feeds, and the outside end is no step of its own", async () => {
  const changes = await compared(connected(), connected("Подключение"))
  const { schemas: _schemas, ...bare } = changes

  expect(read(changes)).toMatchObject([{ label: "Продажи", kind: "changed", reasons: [{ kind: "links" }] }])
  expect(read(changes)[0].facts.filter((fact) => !fact.same)).toEqual([
    { label: "Вход «in»", before: "не подключён", after: "← источник вне сценария", same: false },
  ])
  expect(read(changes, "en")[0].facts.filter((fact) => !fact.same)).toEqual([
    { label: "Input “in”", before: "not connected", after: "← a source outside the workflow", same: false },
  ])
  // A comparison that was too large for the snapshots tells the same from its edits alone.
  expect(read(bare)).toMatchObject([
    { label: "Продажи", kind: "changed", linkChanges: ["Вход «in» · добавлена связь ← источник вне сценария"] },
  ])
})

test("an outside link that was replaced does not read as the same one", async () => {
  const changes = await compared(connected("Подключение"), connected("Замена"))
  const { schemas: _schemas, ...bare } = changes

  expect(read(changes)).toHaveLength(1)
  expect(read(changes)[0].facts.filter((fact) => !fact.same)).toEqual([
    { label: "Вход «in»", before: "← источник вне сценария", after: "← источник вне сценария (другая связь)", same: false },
  ])
  expect(read(bare)[0].linkChanges).toEqual([
    "Вход «in» · удалена связь ← источник вне сценария", "Вход «in» · добавлена связь ← источник вне сценария",
  ])
})

// Loginom 7.4.2 saved these two: a node of the scenario refers to a node of another package.
test.each(["Города — неделя", "Отчёт директору"])("the diagram opens a real package with an outside reference: %s", async (name) => {
  const bytes = await Bun.file(new URL(`../../../docs/testing/loginom-ai-agent/stage-d/fixtures/${name}.lgp`, import.meta.url)).bytes()
  const file = Buffer.from(bytes).toString("base64")
  const target = { originalPath: "/analyst/Sales.lgp", copyPath: "/analyst/copies/Sales.lgp", revision: "ab".repeat(32) }
  const review = await projectPackageReview({ ...target, original: file, copy: file }, true)
  const pair = review && packageChangeDiagram({ ...review, v: 1, sessionID: "ses_sales", turnID: "msg_save" })

  expect(pair?.after.workflows[0]?.links.length).toBeGreaterThan(0)
  expect(pair && [...schemaNodeChanges(pair).keys()]).toEqual([])
})

test.each([
  ["straight to the step", ["Подключение → Продажи.in", "Продажи → Выход.q"], ["Подготовка продаж.q → Сумма"], []],
  ["through a port of the submodel", ["Вход.p → Продажи.in", "Продажи → Выход.q"], ["Подключение → Подготовка продаж.p", "Подготовка продаж.q → Сумма"], ["p"]],
])("a step collapsed with its outside link is not a changed step: %s", async (_, own, links, ports) => {
  const changes = await compared(
    connected("Подключение"),
    workflow([submodel("Подготовка продаж", { in: ports, out: ["q"] }, [step("Продажи")], own), step("Сумма")], links),
  )
  const pair = packageChangeDiagram(changes)

  expect(read(changes).map(({ label, steps }) => [label, steps])).toEqual([["Подготовка продаж", 1]])
  expect(pair && [...schemaNodeChanges(pair).keys()]).toEqual([guid("Подготовка продаж")])
})

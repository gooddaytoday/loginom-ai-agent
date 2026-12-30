import { expect, test } from "bun:test"
import { projectPackageReview } from "../src/package-review-project"
import { savedPackage } from "./fixture/text-import-package"

const guid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`
const [request, total, first, second, block, missing, connection, another] = [1, 2, 3, 4, 5, 7, 8, 9].map(guid)

const node = (id: string, label: string, engine = "", type = "TBGCalcData") =>
  `<Item Guid="${id}" DisplayName="${label}"><Component><Engine xsi:type="${type}">${engine}</Engine></Component></Item>`
const calculator = (id: string, label: string, formula: string) =>
  node(id, label, `<Expressions><Item Name="value" DisplayName="Value" Expression="${formula}"/></Expressions>`)
const link = (from: string, to: string) =>
  `<Item><SourcePort NodeGuid="${from}" PortGuid="out"/><TargetPort NodeGuid="${to}" PortGuid="in"/></Item>`
const workflow = (nodes: string, links: string, service = "") =>
  `<WorkFlow><Nodes>${nodes}</Nodes><Links>${links}</Links><ServiceLinks>${service}</ServiceLinks></WorkFlow>`
const submodel = (id: string, label: string, nodes: string, service = "") =>
  node(id, label, `<ModelUnit>${workflow(nodes, "", service)}</ModelUnit>`, "TBGModelGenericComponentEngine")
const lgp = (service: string, { formula = "a", links = link(request, total) } = {}) =>
  savedPackage(workflow(node(request, "Request") + calculator(total, "Total", formula), links, service))

const compare = async (before: Uint8Array | Promise<Uint8Array>, after: Uint8Array | Promise<Uint8Array>) => {
  const [original, copy] = await Promise.all([before, after])
  return projectPackageReview({
    originalPath: "/analyst/Sales.lgp",
    copyPath: "/analyst/copies/Sales.lgp",
    revision: "ab".repeat(32),
    original: Buffer.from(original).toString("base64"),
    copy: Buffer.from(copy).toString("base64"),
  }, true)
}

test.each([["without a connection", ""], ["with a node that uses a module connection", link(connection, request)]])(
  "a package %s shows exactly the changed formula",
  async (_, service) => {
    const review = await compare(lgp(service), lgp(service, { formula: "a * 2" }))
    expect(review?.edits).toEqual([{ kind: "node_configured", guid: total, label: "Total" }])
    expect(review?.schemaPair).toBeDefined()
  },
)

// Loginom 7.4.2 saved these two: a node of the scenario refers to a node of another package.
test.each(["Города — неделя", "Отчёт директору"])("a real package with an outside reference is compared: %s", async (name) => {
  const bytes = await Bun.file(new URL(`../../../docs/testing/loginom-ai-agent/stage-d/fixtures/${name}.lgp`, import.meta.url)).bytes()
  const review = await compare(bytes, bytes)
  expect(review?.edits).toEqual([])
  expect(review?.schemaPair).toBeDefined()
})

test("an outside link that was added, removed or replaced is an edit", async () => {
  const edit = (kind: "link_added" | "link_removed", source: string) =>
    ({ kind, link: { source, output: "out", target: request, input: "in" }, sourceLabel: "", targetLabel: "Request" })
  const [plain, connected, replaced] = [lgp(""), lgp(link(connection, request)), lgp(link(another, request))]
  expect((await compare(plain, connected))?.edits).toEqual([edit("link_added", connection)])
  expect((await compare(connected, plain))?.edits).toEqual([edit("link_removed", connection)])
  expect((await compare(connected, replaced))?.edits).toEqual([edit("link_removed", connection), edit("link_added", another)])
})

test("only the source of a service link may be outside the workflow", async () => {
  for (const broken of [lgp("", { links: link(missing, total) }), lgp("", { links: link(request, missing) }), lgp(link(connection, missing))])
    expect(await compare(lgp(""), broken)).toBeUndefined()
})

test("an outside link inside a submodel is compared too", async () => {
  const model = (service: string) => savedPackage(workflow(submodel(block, "Model", node(request, "Request"), service), ""))
  expect((await compare(model(link(connection, request)), model(link(connection, request))))?.edits).toEqual([])
  expect((await compare(model(link(connection, request)), model(link(another, request))))?.edits).toMatchObject([
    { kind: "link_removed", link: { source: connection, target: request } },
    { kind: "link_added", link: { source: another, target: request } },
  ])
})

test("a node that moves into a submodel keeps its outside link, even when the GUID of the source is repeated", async () => {
  const models = submodel(first, "Model A", node(connection, "Echo")) + submodel(second, "Model B", node(connection, "Echo"))
  const service = link(connection, request)
  const review = await compare(
    savedPackage(workflow(models + node(request, "Request"), "", service)),
    savedPackage(workflow(models + submodel(block, "Model C", node(request, "Request"), service), "")),
  )
  expect(review?.edits).toEqual([{ kind: "node_added", node: { guid: block, label: "Model C" } }])
})

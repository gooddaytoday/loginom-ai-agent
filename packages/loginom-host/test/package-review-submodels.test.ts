import { expect, test } from "bun:test"
import { projectPackageReview } from "../src/package-review-project"
import { savedPackage } from "./fixture/text-import-package"

// Loginom gives these three the same GUID in every workflow of every package.
const variables = "6620f9de-e585-39c7-88a9-35255088ebb7"
const input = "da493381-d79a-3458-8192-b3fa1602118b"
const output = "0227b0f2-f56a-3ccd-9002-2addf19da5bb"
const guid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`
const [source, first, second, total, outlet] = [1, 2, 3, 4, 5].map(guid)

const node = (id: string, label: string, engine = "", type = "TBGCalcData") =>
  `<Item Guid="${id}" DisplayName="${label}"><Component><Engine xsi:type="${type}">${engine}</Engine></Component></Item>`
const calculator = (id: string, label: string, formula: string) =>
  node(id, label, `<Expressions><Item Name="value" DisplayName="Value" Expression="${formula}"/></Expressions>`)
const link = (from: string, to: string) =>
  `<Item><SourcePort NodeGuid="${from}" PortGuid="out"/><TargetPort NodeGuid="${to}" PortGuid="in"/></Item>`
const workflow = (nodes: string, links: string, service: string) =>
  `<WorkFlow><Nodes>${nodes}</Nodes><Links>${links}</Links><ServiceNodes>${node(variables, "Variables")}${service}</ServiceNodes></WorkFlow>`
const submodel = (id: string, label: string, nodes: string, links: string) =>
  node(id, label, `<ModelUnit>${workflow(nodes, links, node(input, "Input") + node(output, "Output"))}</ModelUnit>`,
    "TBGModelGenericComponentEngine")

const inner = { first: guid(11), second: guid(12) }
const modelA = (formula = "a", links = link(input, inner.first) + link(inner.first, output)) =>
  submodel(first, "Model A", calculator(inner.first, "Inner A", formula), links)
const modelB = (label = "Inner B") =>
  submodel(second, "Model B", calculator(inner.second, label, "b"), link(input, inner.second) + link(inner.second, output))
const lgp = (...models: string[]) => savedPackage(workflow(node(source, "Source") + models.join(""), link(variables, source), ""))

const compare = async (before: Promise<Uint8Array>, after: Promise<Uint8Array>) => {
  const [original, copy] = await Promise.all([before, after])
  return projectPackageReview({
    originalPath: "/analyst/Sales.lgp",
    copyPath: "/analyst/copies/Sales.lgp",
    revision: "ab".repeat(32),
    original: Buffer.from(original).toString("base64"),
    copy: Buffer.from(copy).toString("base64"),
  })
}

test("a package with submodels shows exactly the changes made inside them", async () => {
  const review = await compare(lgp(modelA(), modelB()), lgp(modelA("a * 2"), modelB("Renamed")))
  expect(review?.edits).toEqual([
    { kind: "node_configured", guid: inner.first, label: "Inner A" },
    { kind: "node_renamed", guid: inner.second, from: "Inner B", to: "Renamed" },
  ])
  expect(review?.schemas?.after.nodes.find((entry) => entry.guid === inner.first)?.expressions).toEqual([
    { name: "Value", expression: "a * 2" },
  ])
  expect(review?.schemaPair).toBeDefined()
})

test("a new submodel adds only its own nodes, whether it is the first one or not", async () => {
  for (const present of [[], [modelA()]]) {
    const review = await compare(lgp(...present), lgp(...present, modelB()))
    const edits = review?.edits ?? []
    expect(edits.flatMap((edit) => (edit.kind === "node_added" ? [edit.node.label] : []))).toEqual([
      "Model B", "Inner B", "Variables", "Input", "Output",
    ])
    expect(edits.flatMap((edit) => (edit.kind === "link_added" ? [[edit.sourceLabel, edit.targetLabel]] : []))).toEqual([
      ["Input", "Inner B"], ["Inner B", "Output"],
    ])
    expect(edits).toHaveLength(7)
  }
})

test("a link removed inside one submodel is not confused with the same link of another", async () => {
  const review = await compare(lgp(modelA(), modelB()), lgp(modelA("a", link(input, inner.first)), modelB()))
  expect(review?.edits).toMatchObject([
    { kind: "link_removed", link: { source: inner.first, target: `${output}@${first}` }, sourceLabel: "Inner A", targetLabel: "Output" },
  ])
})

test("a package without repeated nodes keeps plain GUIDs, and a node doubled inside one workflow is still refused", async () => {
  const chain = (...nodes: string[]) => savedPackage(workflow(nodes.join(""), link(variables, source), ""))
  const added = await compare(chain(node(source, "Source")), chain(node(source, "Source"), node(total, "Total")))
  expect(added?.edits).toEqual([{ kind: "node_added", node: { guid: total, label: "Total" } }])
  const relinked = await compare(chain(node(source, "Source")), savedPackage(workflow(node(source, "Source"), "", "")))
  expect(relinked?.edits).toMatchObject([{ kind: "link_removed", link: { source: variables, target: source } }])
  expect(await compare(chain(node(source, "Source")), chain(node(source, "Source"), node(outlet, "A"), node(outlet, "B")))).toBeUndefined()
})

test("a node repeated in two submodels keeps its own settings in the diagram of each", async () => {
  const twin = (formula: string) =>
    submodel(second, "Model B", calculator(inner.first, "Inner A", formula), link(input, inner.first) + link(inner.first, output))
  const review = await compare(lgp(modelA(), twin("b")), lgp(modelA(), twin("b * 2")))
  expect(review?.edits).toEqual([{ kind: "node_configured", guid: `${inner.first}@${second}`, label: "Inner A" }])
  expect(review?.schemaPair?.after.workflows[0]?.submodels.map((model) => model.nodes[0]?.expressions?.[0]?.expression)).toEqual(["a", "b * 2"])
})

test("a package of two modules is compared too", async () => {
  const modules = (label: string) =>
    savedPackage(workflow(node(source, "Source"), link(variables, source), ""), workflow(node(total, label), link(variables, total), ""))
  const review = await compare(modules("Total"), modules("Renamed"))
  expect(review?.edits).toEqual([{ kind: "node_renamed", guid: total, from: "Total", to: "Renamed" }])
})

const indented = (xml: string, depth: number) => xml.replaceAll("><", `>\n${"\t".repeat(depth)}<`)
const configured = async (before: Promise<Uint8Array>, after: Promise<Uint8Array>) =>
  (await compare(before, after))?.edits.flatMap((edit) => (edit.kind === "node_configured" ? [edit.label] : [])) ?? []

test("a node collapsed into a submodel lies deeper in the file and keeps its settings", async () => {
  const bound = (id: string, label: string, formula: string) => calculator(id, label, formula).replace("</Engine>",
    `</Engine><PropBinder><PropertyBindSavers><Item PropertyPath="FileName"><Value><Name/></Value></Item></PropertyBindSavers></PropBinder>`)
  const step = (depth: number, formula = "a") => indented(bound(inner.first, "Inner A", formula), depth)
  const flat = savedPackage(workflow(node(source, "Source") + step(4), link(source, inner.first), ""))
  const collapsed = (formula?: string) => savedPackage(workflow(
    node(source, "Source") + submodel(first, "Model A", step(10, formula), link(input, inner.first)), link(source, first), ""))

  expect(await configured(flat, collapsed())).toEqual([])
  expect(await configured(flat, collapsed("a * 2"))).toEqual(["Inner A"])
})

test("the text inside a setting is compared to the last character", async () => {
  const scripted = (script: string, depth: number) => savedPackage(workflow(
    node(source, "Script", `\n${"\t".repeat(depth)}<Code>\n${"\t".repeat(depth + 1)}<Script>${script}</Script>\n${"\t".repeat(depth)}</Code>\n`, "TBGScript"), "", ""))

  expect(await configured(scripted("a = 1\n  b = 2", 3), scripted("a = 1\n  b = 2", 9))).toEqual([])
  for (const [before, after] of [["a = 1", "a =  1"], ["a\n b", "a\n  b"], ["a", "a "], [" ", "  "], ["", " "]])
    expect(await configured(scripted(before, 3), scripted(after, 3))).toEqual(["Script"])
})

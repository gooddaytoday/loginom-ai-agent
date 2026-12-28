import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { projectPackageReview } from "../src/package-review-project"
import { savedPackage } from "./fixture/text-import-package"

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

/** A package that Loginom saved, and the same one with a change in the XML of its module. */
async function savedPair(task: string, change: (xml: string) => string) {
  const original = await Bun.file(new URL(`../../../evals/tasks/${task}/reference.lgp`, import.meta.url)).bytes()
  const zip = new ZipReader(new Uint8ArrayReader(original), { useWebWorkers: false })
  const copy = new ZipWriter(new Uint8ArrayWriter())
  for (const entry of await zip.getEntries()) {
    if (entry.directory || !entry.getData) continue
    const bytes = await entry.getData(new Uint8ArrayWriter())
    const xml = entry.filename === "Unit_0/Unit.xml" ? new TextDecoder().decode(bytes) : undefined
    const changed = xml && change(xml)
    if (xml) expect(changed).not.toBe(xml)
    await copy.add(entry.filename, changed ? new TextReader(changed) : new Uint8ArrayReader(bytes), { useWebWorkers: false })
  }
  await zip.close()
  return [original, await copy.close()] as const
}

const wilson = "analytic-business/wilson-conversion-interval-business"

test.each([
  ["the facts of a cross table", "analytic-business/paired-change-dispersion-business", 'AggregationTypes="ctatCount ctatAvg ctatStdDev"', 'AggregationTypes="ctatMax"'],
  ["an excluded field", wilson, 'TBGReformColumnDefExtension" Excluded="true"', 'TBGReformColumnDefExtension"'],
  ["the new type of a field", wilson, 'DataType="dtInteger" ChangedInfo="fpDataType"', 'DataType="dtString" ChangedInfo="fpDataType"'],
  ["what replaces a missing value", wilson, 'ActionNull="anZeroValue"', 'ActionNull="anMean"'],
  ["a function of a date", "analytic/monthly-demand", 'Function="drMonth"', 'Function="drYear"'],
  ["the function of a group", wilson, 'GroupFunctions="gdSum"', 'GroupFunctions="gdMax"'],
])("a real package tells the node whose column setting was changed: %s", async (_, task, from, to) => {
  const review = await compare(...await savedPair(task, (xml) => xml.replace(from, to)))
  expect(review?.edits).toMatchObject([{ kind: "node_configured" }])
})

test("the text that replaces a missing value changes the node and stays out of the history", async () => {
  const review = await compare(...await savedPair(wilson, (xml) => xml.replace('NullStrValue="Не задано"', 'NullStrValue="privateText"')))
  expect(review?.edits).toMatchObject([{ kind: "node_configured" }])
  expect(JSON.stringify(review)).not.toContain("privateText")
})

test("a real package whose sources alone changed has no changed node below them", async () => {
  const [before, after] = await savedPair(wilson, (xml) => xml.replace(/<InputSockets>[\s\S]*?<\/InputSockets>/g, (sockets) => sockets
    .replace(/(<Item Name="[^"]*") (?:DisplayName="[^"]*" )?DataType="\w+" DataKind="\w+"/g, '$1 DisplayName="New label" DataType="dtVariant" DataKind="dkUndefined"')
    // The new column arrives the way every column that nobody configured is saved: without a usage.
    .replace(/<Item Name="[^"]*"(?:(?!UsageType)[^>])*InputColumnInfoName="[^"]*">[\s\S]*?<\/Extensions>\s*<\/Item>/, (item) =>
      item.replace(/Name="[^"]*"/, 'Name="fresh"').replace(/InputColumnInfoName="[^"]*"/, 'InputColumnInfoName="fresh"') + item)))
  expect((await compare(before, after))?.edits).toEqual([])
})

test("column settings at another depth of the file are the same settings", async () => {
  const pair = await savedPair("analytic/monthly-demand", (xml) => xml.replace(/>\s+</g, ">\n<"))
  expect((await compare(...pair))?.edits).toEqual([])
})

type Column = { usage?: string; own?: string; label?: string; type?: string; from?: string }
const column = (name: string, { usage, own = "", label, type = "dtFloat", from = name }: Column = {}) =>
  `<Item Name="${name}" ${label ? `DisplayName="${label}"` : ""} DataType="${type}" DataKind="dkContinuous" ${usage ? `UsageType="${usage}"` : ""} InputColumnInfoName="${from}">` +
  `<Extensions><Item Guid="cross"><Extension xsi:type="TBGCrossTabColumnDefExtension" ${own}/></Item></Extensions></Item>`
const crossTable = (columns: string[], statistics = "") => savedPackage(
  `<WorkFlow><Nodes><Item Guid="cross" DisplayName="Cross table"><Component><InputSockets><Item Name="DataSource"><Socket>` +
  `<DataSource SyncThroughColumns="true"><ColumnDefs>${columns.join("")}</ColumnDefs>${statistics}</DataSource></Socket></Item></InputSockets>` +
  `<Engine xsi:type="TBGCrossTabEngine"/></Component></Item></Nodes></WorkFlow>`)

const region = column("region", { usage: "utActive" })
const month = (order = "") => column("month", { usage: "utGroup", own: order })
const year = (order = 'Order="1"') => column("year", { usage: "utGroup", own: order })
const amount = (own = 'AggregationTypes="ctatSum"') => column("amount", { usage: "utValue", own })
const table = [region, month(), year(), amount(), column("note")]

test.each([
  ["nothing", table],
  ["a label, a type or a kind", [region, month(), year(), column("amount", { usage: "utValue", own: 'AggregationTypes="ctatSum"', label: "Amount", type: "dtInteger" }), column("note", { type: "dtString" })]],
  ["the order of the columns", table.toReversed()],
  ["a new column", [column("fresh"), ...table, column("fresher", { usage: "utUseless" })]],
  ["a column that is gone, used or not", [region, year(""), amount()]],
  ["a column that kept its settings under a new name", [region, month(), year(), column("total", { usage: "utValue", own: 'AggregationTypes="ctatSum"' }), column("note")]],
])("the source of a node changed, not the node: %s", async (_, columns) => {
  expect((await compare(crossTable(table), crossTable(columns, '<Statistics RowCount="8"/>')))?.edits).toEqual([])
})

test.each([
  ["another function", [region, month(), year(), amount('AggregationTypes="ctatMax"'), column("note")]],
  ["another usage", [region, month(), year(), amount(), column("note", { usage: "utActive" })]],
  ["another order of the used columns", [region, month('Order="1"'), year(""), amount(), column("note")]],
  ["another name for the same field", [region, month(), year(), column("total", { usage: "utValue", own: 'AggregationTypes="ctatSum"', from: "amount" }), column("note")]],
  ["a new column that the node already uses", [...table, column("fresh", { usage: "utValue", own: 'Order="1" AggregationTypes="ctatAvg"' })]],
])("the node itself changed: %s", async (_, columns) => {
  expect((await compare(crossTable(table), crossTable(columns)))?.edits).toEqual([{ kind: "node_configured", guid: "cross", label: "Cross table" }])
})

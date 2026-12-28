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
const clusters = "analytic-business/three-type-minimum-sse-business"
const trials = 'Name="trials" DataType="dtFloat" DataKind="dkContinuous" OriginType="iotCustom"'

test.each([
  ["the facts of a cross table", "analytic-business/paired-change-dispersion-business", 'AggregationTypes="ctatCount ctatAvg ctatStdDev"', 'AggregationTypes="ctatMax"'],
  ["an excluded field", wilson, 'TBGReformColumnDefExtension" Excluded="true"', 'TBGReformColumnDefExtension"'],
  ["the new type of a field", wilson, 'DataType="dtInteger" ChangedInfo="fpDataType"', 'DataType="dtString" ChangedInfo="fpDataType"'],
  ["what replaces a missing value", wilson, 'ActionNull="anZeroValue"', 'ActionNull="anMean"'],
  ["a function of a date", "analytic/monthly-demand", 'Function="drMonth"', 'Function="drYear"'],
  ["the function of a group", wilson, 'GroupFunctions="gdSum"', 'GroupFunctions="gdMax"'],
  ["the name of an output field", wilson, trials, trials.replace("trials", "attempts")],
  ["the label of an output field", wilson, trials, trials.replace(" ", ' DisplayName="Attempts" ')],
  ["a field left out of the output", clusters,
    /<Item Name="objects" DataType="dtInteger" DataKind="dkContinuous">[\s\S]*?<\/Extensions>\s*<\/Item>([\s\S]*?<PatternDefs>)/, '$1<Item Guid="left" Name="objects" DataType="dtInteger"/>'],
])("a real package tells the node whose column setting was changed: %s", async (_, task, from, to) => {
  const review = await compare(...await savedPair(task, (xml) => xml.replace(from, to)))
  expect(review?.edits).toMatchObject([{ kind: "node_configured" }])
})

test("the text that replaces a missing value changes the node and stays out of the history", async () => {
  const review = await compare(...await savedPair(wilson, (xml) => xml.replace('NullStrValue="Не задано"', 'NullStrValue="privateText"')))
  expect(review?.edits).toMatchObject([{ kind: "node_configured" }])
  expect(JSON.stringify(review)).not.toContain("privateText")
})

test.each([wilson, clusters])("a real package whose sources alone changed has no changed node below them: %s", async (task) => {
  const [before, after] = await savedPair(task, (xml) => xml.replace(/<InputSockets>[\s\S]*?<\/InputSockets>/g, (sockets) => sockets
    .replace(/(<Item Name="[^"]*") (?:DisplayName="[^"]*" )?DataType="\w+" DataKind="\w+"/g, '$1 DisplayName="New label" DataType="dtVariant" DataKind="dkUndefined"')
    // The new column arrives the way every column that nobody configured is saved: without a usage.
    .replace(/<Item Name="[^"]*"(?:(?!UsageType)[^>])*InputColumnInfoName="[^"]*">[\s\S]*?<\/Extensions>\s*<\/Item>/, (item) =>
      item.replace(/Name="[^"]*"/, 'Name="fresh"').replace(/InputColumnInfoName="[^"]*"/, 'InputColumnInfoName="fresh"') + item))
    .replace(/<OutputSockets>[\s\S]*?<\/OutputSockets>/g, (sockets) => sockets
      .replace(/DataType="\w+" DataKind="\w+"/g, 'DataType="dtVariant" DataKind="dkUndefined"')
      .replace(/(<Item Name="[^"]*") (?:DisplayName="[^"]*" )?(DataType="\w+" DataKind="\w+">)/g, '$1 DisplayName="New label" $2')
      .replace(/<Item Name="[^"]*" DisplayName="New label"[\s\S]*?<\/Extensions>\s*<\/Item>/, "")))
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
const crossTable = (columns: string[], { statistics = "", output = "", engine = "" } = {}) => savedPackage(
  `<WorkFlow><Nodes><Item Guid="cross" DisplayName="Cross table"><Component><InputSockets><Item Name="DataSource"><Socket>` +
  `<DataSource SyncThroughColumns="true"><ColumnDefs>${columns.join("")}</ColumnDefs>${statistics}</DataSource></Socket></Item></InputSockets>` +
  `<OutputSockets><Item Name="DataSource"><Socket>${output}</Socket></Item></OutputSockets>` +
  `<Engine xsi:type="TBGCrossTabEngine" ${engine}/></Component></Item></Nodes></WorkFlow>`)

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
  // What Loginom 7.4.2 writes once the type of a used field has changed and the node has run: the old columns stay as they were.
  ["the type of used fields, each added once more", [...table, ...["month", "amount"].map((from, index) => column(`COL${index + 9}`, { from, label: from, type: "dtString" }))]],
])("the source of a node changed, not the node: %s", async (_, columns) => {
  expect((await compare(crossTable(table), crossTable(columns, { statistics: '<Statistics RowCount="8"/>' })))?.edits).toEqual([])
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

test("a cross table that has collected its categories is the same node", async () => {
  expect((await compare(crossTable(table), crossTable(table, { engine: 'Trained="true"' })))?.edits).toEqual([])
})

const field = (name: string, { from = name, label = "", own = false, type = "dtFloat" } = {}) =>
  `<Item Name="${name}" ${label && `DisplayName="${label}"`} DataType="${type}" DataKind="dkContinuous" ${own ? 'OriginType="iotCustom"' : ""}>` +
  `<Extensions><Item Guid="mapping"><Extension xsi:type="TBGColumnDefMappingExtension"><Mapping Source="${from}"/></Extension></Item></Extensions></Item>`
const output = (fields: string[], { left = ["note"], sync = "" } = {}) =>
  `<DataSource ${sync}><ColumnDefs>${fields.join("")}</ColumnDefs><PatternDefs>${left.map((name) => `<Item Guid="${name}" Name="${name}"/>`).join("")}</PatternDefs></DataSource>`
const sync = 'SyncThroughColumns="true"'

const total = field("total", { from: "amount", label: "Total", own: true })
const shown = [field("region"), field("year"), total]

test.each([
  ["nothing", output(shown)],
  ["a label, a type or a kind", output([field("region", { label: "Region" }), field("year", { type: "dtInteger" }), field("total", { from: "amount", label: "Total", own: true, type: "dtInteger" })])],
  ["a field that is gone, shown or left out", output([field("year"), total], { left: [] })],
  ["a new field that the output does not show", output(shown, { left: ["note", "fresh"] })],
  ["a field that kept its settings under a new name", output([field("region"), field("year"), field("total", { from: "revenue", label: "Total", own: true })])],
])("the source of an output changed, not the node: %s", async (_, after) => {
  expect((await compare(crossTable(table, { output: output(shown) }), crossTable(table, { output: after })))?.edits).toEqual([])
})

test.each([
  ["another name", output([field("region"), field("year"), field("sum", { from: "amount", label: "Total", own: true })])],
  ["another label", output([field("region"), field("year"), field("total", { from: "amount", label: "Sum", own: true })])],
  ["another order", output([field("year"), field("region"), total])],
  ["a field left out", output([field("region"), total], { left: ["note", "year"] })],
  ["a field shown again", output([...shown, field("note")], { left: [] })],
  ["a new field", output([...shown, field("fresh")])],
  ["all fields as they come", output([total], { sync })],
])("the output of the node itself changed: %s", async (_, after) => {
  expect((await compare(crossTable(table, { output: output(shown) }), crossTable(table, { output: after })))?.edits)
    .toEqual([{ kind: "node_configured", guid: "cross", label: "Cross table" }])
})

test("the first setting of an output that takes all fields is an edit", async () => {
  const plain = crossTable(table, { output: output([], { sync, left: [] }) })
  for (const after of [output([total], { sync, left: [] }), output([], { sync })])
    expect((await compare(plain, crossTable(table, { output: after })))?.edits).toHaveLength(1)
})

test("a cross table with sliding categories shows the new ones of its data by itself", async () => {
  const sliding = (fields: string[]) => crossTable(table, { output: output(fields), engine: 'SlidingUniqueValues="true"' })
  expect((await compare(sliding(shown), sliding([...shown, field("fresh")])))?.edits).toEqual([])
})

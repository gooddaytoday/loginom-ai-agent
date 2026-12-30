import { expect, test } from "bun:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { extractPackage } from "../src/package-docs/extract"
import { savedPackageSchema, windowPackageSchema } from "../src/package-schema"
import { savedPackageWithNodes } from "./fixture/text-import-package"

const evals = join(import.meta.dir, "../../../evals")
async function saved(path: string) {
  return savedPackageSchema("reference.lgp", await readFile(join(evals, path)))
}

test("saved schema reads positions, endpoints and filter conditions from evaluation packages", async () => {
  const schema = await saved("tasks/filter-active-rows/reference.lgp")
  expect(schema).toMatchObject({ source: "saved", scope: "package", complete: true })
  expect(new Date(schema.observed_at).toISOString()).toBe(schema.observed_at)
  const workflow = schema.workflows[0]
  expect(workflow.nodes.find((node) => node.label === "Filter")).toMatchObject({
    guid: "c34cbf70-4971-4537-8607-d3e5e422556a",
    position: { x: 480, y: 224 },
    filter_conditions: [{ field: "Active", relation: "frtIsTrue", join: "ctAnd", value: null }],
  })
  expect(workflow.links[0]).toEqual({
    source: { node_guid: "88fa4542-2b78-4dfb-858b-6372f0b0446a", port_guid: "58f7e6c3-511e-39d7-8853-036e0a1a7612" },
    target: { node_guid: "c34cbf70-4971-4537-8607-d3e5e422556a", port_guid: "9dc72a3f-56bf-3bfc-84ec-f979daf4da6b" },
  })
  const threshold = await saved("fixtures/calibration/low-liquidity-companies/reference.lgp")
  expect(
    threshold.workflows.flatMap((workflow) => workflow.nodes.flatMap((node) => node.filter_conditions ?? [])),
  ).toContainEqual({ field: "current_ratio", relation: "frtLess", join: "ctAnd", value: "1" })
})

test("saved schema keeps both bounds of an interval filter condition", async () => {
  const schema = await saved("tasks/analytic-business/observed-purchase-cohort-retention-business/reference.lgp")
  const conditions = schema.workflows.flatMap((workflow) => workflow.nodes.flatMap((node) => node.filter_conditions ?? []))
  expect(conditions).toContainEqual({
    field: "age_month",
    relation: "frtBetween",
    join: "ctAnd",
    value: null,
    lower_bound: "0",
    upper_bound: "2",
  })
  expect(conditions).toContainEqual({ field: "invoice_id", relation: "frtNotStartingWith", join: "ctAnd", value: "C" })
})

test("saved schema reports text-import settings without attributing them to other nodes", async () => {
  const schema = await saved("tasks/filter-active-rows/reference.lgp")
  const nodes = schema.workflows[0].nodes
  expect(nodes.find((node) => node.type === "TBGImportTextFile")?.text_import).toEqual({
    file_or_url: "data/orders.csv",
    column_separator: ",",
  })
  expect(nodes.find((node) => node.type === "TBGExportTextFile")).not.toHaveProperty("text_import")
})

async function savedWithTextImports(nodes: string) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add("PackageInfo.xml", new TextReader('<PackageInfo Name="Fixture"/>'), { useWebWorkers: false })
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(`
    <Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <WorkFlow><Nodes>${nodes}</Nodes></WorkFlow>
    </Unit>
  `),
    { useWebWorkers: false },
  )
  return savedPackageSchema("import.lgp", await zip.close())
}

test("saved schema keeps the file URL and explicit separator without inferring missing settings", async () => {
  const url = "https://example.invalid/" + "a".repeat(500)
  const schema = await savedWithTextImports(`
    <Item Name="With source">
      <Component><Engine xsi:type="TBGImportTextFile" FileName="${url}" DelimiterChar="&#9;"/></Component>
    </Item>
    <Item Name="With separator">
      <Component><Engine xsi:type="TBGImportTextFile" DelimiterChar=""/></Component>
    </Item>
    <Item Name="Unconfigured">
      <Component><Engine xsi:type="TBGImportTextFile"/></Component>
    </Item>
  `)
  const nodes = schema.workflows[0].nodes
  expect(nodes[0].text_import).toEqual({ file_or_url: url, column_separator: "\t" })
  expect(nodes[1].text_import).toEqual({ column_separator: "" })
  expect(nodes[2]).not.toHaveProperty("text_import")
})

test("saved schema omits URL secrets and discards the ambiguous tail after a query or fragment", async () => {
  const local = "data/Вход #1/*.csv"
  const sources = [
    [
      local,
      "https://fixture-sensitive-user:fixture-sensitive-password@example.invalid/orders.csv?token=part|fixture-sensitive-query#fixture-sensitive-fragment",
    ].join("|"),
    "HTTP://example.invalid/clients.tsv#part|fixture-sensitive-fragment",
    "https://fixture-sensitive-user|fixture-sensitive-password@example.invalid/customers.csv",
    "https://[invalid]/malformed.csv?token=fixture-sensitive-malformed",
    ["https://example.invalid/public.csv", local].join("|"),
  ]
  const schema = await savedWithTextImports(
    sources
      .map(
        (source, index) => `
    <Item Name="Import ${index}">
      <Component><Engine xsi:type="TBGImportTextFile" FileName="${source}" DelimiterChar="&#9;"/></Component>
    </Item>
  `,
      )
      .join(""),
  )
  expect(JSON.stringify(schema)).not.toContain("fixture-sensitive")
  expect(schema.workflows[0].nodes.map((node) => node.text_import)).toEqual([
    { file_or_url: `${local}|https://example.invalid/orders.csv`, column_separator: "\t" },
    { file_or_url: "http://example.invalid/clients.tsv", column_separator: "\t" },
    { file_or_url: "[URL omitted]", column_separator: "\t" },
    { file_or_url: "[URL omitted]", column_separator: "\t" },
    { file_or_url: `https://example.invalid/public.csv|${local}`, column_separator: "\t" },
  ])
})

test("saved schema reports grouping keys and measures and keeps the nested workflow keys", async () => {
  const grouped = await saved("tasks/group-sum-qty/reference.lgp")
  expect(grouped.workflows[0].nodes.find((node) => node.label === "Group")?.grouping_fields).toEqual([
    { field: "Item", role: "group", functions: null },
    { field: "Qty", role: "measure", functions: "gdSum" },
  ])
  const nested = await savedPackageSchema(
    "deep.lgp",
    await readFile(join(import.meta.dir, "fixtures/package-docs/deep.lgp")),
  )
  const module = nested.workflows[0]
  const child = module.submodels[0]
  const grandchild = child.submodels[0]
  expect(child.key.slice(0, -1)).toEqual(module.key)
  expect(grandchild.key.slice(0, -1)).toEqual(child.key)
  expect(module.nodes.some((node) => node.label === child.label && node.guid === child.key.at(-1))).toBe(true)
  expect(child.nodes.some((node) => node.label === grandchild.label && node.guid === grandchild.key.at(-1))).toBe(true)
  expect(grandchild.submodels[0].nodes[0]).toMatchObject({ type: "TBGJavaScript" })
})

test("saved edit fixtures keep node and port GUIDs across a changed export", async () => {
  const base = "tasks/local-path-scenarios/local-lgp-edit/"
  const source = base + "data/Пакет #1/sales.lgp"
  const edited = base + "reference.lgp"
  const before = (await saved(source)).workflows[0]
  const after = (await saved(edited)).workflows[0]
  const exportPath = async (path: string) =>
    (await extractPackage(join(evals, path))).modules[0].workflow_nodes.find((node) => node.label === "ExportCSV")
      ?.settings_main.FileName
  expect(await exportPath(source)).not.toBe(await exportPath(edited))
  expect(after.nodes.map((node) => [node.guid, node.ports.map((port) => port.guid)])).toEqual(
    before.nodes.map((node) => [node.guid, node.ports.map((port) => port.guid)]),
  )
  expect(after.links).toEqual(before.links)
})

test("window identity normalizes UUID spelling and preserves its runtime-only scope", () => {
  const id = "{C34CBF70-4971-4537-8607-D3E5E422556A}"
  const schema = windowPackageSchema({
    name: "Draft",
    document: "doc",
    workflow: "window-workflow",
    navigation_path: ["Module", "Scenario"],
    nodes: [{ guid: id, label: "Filter", type: "transform.filter", ports: [], position: { x: 2, y: 3 } }],
    links: [{ source: id, output: "out", target: id, input: "in" }],
  })
  expect(schema).toMatchObject({
    source: "window",
    scope: "active_workflow",
    complete: false,
    limitations: ["active_workflow_only", "no_submodels", "no_node_settings"],
    workflow: {
      document_id: "doc",
      workflow_id: "window-workflow",
      nodes: [{ guid: "c34cbf70-4971-4537-8607-d3e5e422556a" }],
      links: [{ source: { node_guid: "c34cbf70-4971-4537-8607-d3e5e422556a" } }],
    },
  })
  expect(windowPackageSchema({ workflow_id: "missing scope" })).toBeNull()
})

test("window and saved links share endpoint GUIDs and only a matching table receipt supplies a row count", async () => {
  const [savedLink] = (await saved("tasks/filter-active-rows/reference.lgp")).workflows[0].links
  const native = (id: string | null) => "{" + id?.toUpperCase() + "}"
  const edge = {
    source: native(savedLink.source.node_guid),
    output: native(savedLink.source.port_guid),
    target: native(savedLink.target.node_guid),
    input: native(savedLink.target.port_guid),
  }
  const snapshot = (row_count_receipt?: unknown, kind = "data") =>
    windowPackageSchema({
      name: "Draft",
      document: "doc",
      workflow: "window-workflow",
      navigation_path: [],
      nodes: [
        {
          guid: edge.source,
          label: "Source",
          type: "imports.text",
          position: null,
          ports: [{ guid: edge.output, direction: "output", kind, index: 4, name: "Output" }],
        },
        {
          guid: edge.target,
          label: "Target",
          type: "transform.filter",
          position: null,
          ports: [{ guid: edge.input, direction: "input", kind, index: 2, name: "Input" }],
        },
      ],
      links: [{ ...edge, row_count_receipt, row_count: 123 }],
    })?.workflow.links[0]
  const windowLink = {
    source: { ...savedLink.source, kind: "data", index: 4 },
    target: { ...savedLink.target, kind: "data", index: 2 },
  }
  const started = Date.UTC(2026, 10, 27, 14, 5)
  const receipt = { execution_id: "doc:root:1", port_guid: savedLink.source.port_guid, row_count: 0, execution_started_at: started }
  expect(snapshot({ ...receipt, execution_started_at: undefined })).toEqual(windowLink)
  expect(snapshot(receipt)).toEqual({
    ...windowLink,
    last_execution_row_count: 0,
    last_execution_started_at: started,
  })
  expect(snapshot({ ...receipt, execution_started_at: -1 })).toEqual(windowLink)
  expect(savedLink).not.toHaveProperty("last_execution_row_count")
  expect(snapshot()).toEqual(windowLink)
  expect(snapshot({ ...receipt, port_guid: edge.input })).toEqual(windowLink)
  expect(snapshot({ ...receipt, execution_id: "other:root:1" })).toEqual(windowLink)
  expect(snapshot({ ...receipt, row_count: -1 })).toEqual(windowLink)
  expect(snapshot(receipt, "variables")).toEqual({
    source: { ...windowLink.source, kind: "variables" },
    target: { ...windowLink.target, kind: "variables" },
  })
})

const calculator = (guid: string, expressions: string) => `
  <Item Guid="${guid}" DisplayName="Calc">
    <Component><Engine xsi:type="TBGCalcData"><Expressions>${expressions}</Expressions></Engine></Component>
  </Item>`

test("saved schema carries calculator formulas, join keys and sorting", async () => {
  const bytes = await savedPackageWithNodes(`
    ${calculator("fc23ee66-98eb-4909-97f6-ec3cf3ccb07d", '<Item Name="share" DisplayName="Share" Expression="amount / total"/>')}
    <Item Guid="fd01fb77-1e3c-4826-8ffa-59fcb8e3097c" DisplayName="Join">
      <Component><Engine xsi:type="TBGJoinDataEngine"><Links>
        <Item><Left Name="store_id"/><Right Name="id"/></Item>
      </Links></Engine></Component>
    </Item>
    <Item Guid="0d01fb77-1e3c-4826-8ffa-59fcb8e3097c" DisplayName="Sort">
      <Component><Engine xsi:type="TBGSortingEngine"><SortingColumns>
        <Item Name="amount" SortDirection="sdDesc"/><Item Name="id"/>
      </SortingColumns></Engine></Component>
    </Item>`)
  const nodes = (await savedPackageSchema("sample.lgp", bytes)).workflows[0].nodes

  expect(nodes[0].expressions).toEqual([{ name: "Share", expression: "amount / total" }])
  expect(nodes[1].join_keys).toEqual([{ left: "store_id", right: "id" }])
  expect(nodes[2].sort_fields).toEqual([{ field: "amount", descending: true }, { field: "id", descending: false }])
})

test("formulas that would not fit the diagram are left out instead of losing the diagram", async () => {
  const formula = "x".repeat(900)
  const items = Array.from({ length: 40 }, (_, index) => `<Item Name="f${index}" Expression="${formula}"/>`).join("")
  const nodes = Array.from({ length: 20 }, (_, index) =>
    calculator(`fc23ee66-98eb-4909-97f6-ec3cf3ccb${String(index).padStart(3, "0")}`, items),
  ).join("")
  const schema = await savedPackageSchema("sample.lgp", await savedPackageWithNodes(nodes))

  expect(schema.workflows[0].nodes).toHaveLength(20)
  expect(schema.workflows[0].nodes[0].expressions).toBeUndefined()
})

test("saved schema keeps the column captions its settings name, and only those", async () => {
  const bytes = await savedPackageWithNodes(`
    <Item Guid="fc23ee66-98eb-4909-97f6-ec3cf3ccb07d" DisplayName="Import">
      <Component><Engine xsi:type="TBGImportTextFile"><ColumnDefs>
        <Item Name="Column1" DisplayName="Date"/><Item Name="Column2" DisplayName="Region"/><Item Name="Column9" DisplayName="Unused"/>
      </ColumnDefs></Engine></Component>
    </Item>
    <Item Guid="fd01fb77-1e3c-4826-8ffa-59fcb8e3097c" DisplayName="Filter">
      <Component><Engine xsi:type="TBGFilterDataEngine"><Filter>
        <Item Name="Column6" DisplayName="Amount" RelationType="frtNotEqual" CompareValue="0"/>
      </Filter></Engine></Component>
    </Item>
    <Item Guid="0d01fb77-1e3c-4826-8ffa-59fcb8e3097c" DisplayName="Sort">
      <Component><Engine xsi:type="TBGSortingEngine"><SortingColumns><Item Name="Column1"/><Item Name="id"/></SortingColumns></Engine></Component>
    </Item>`)
  const nodes = (await savedPackageSchema("sample.lgp", bytes)).workflows[0].nodes

  expect(nodes[1].field_labels).toEqual([{ name: "Column6", label: "Amount" }])
  expect(nodes[2].field_labels).toEqual([{ name: "Column1", label: "Date" }])
})

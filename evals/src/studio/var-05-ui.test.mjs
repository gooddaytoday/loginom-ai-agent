import { afterAll, beforeAll, expect, test } from "bun:test"
import { pathToFileURL } from "node:url"
import { variableFixture, scoreVariableCreation } from "./var-05"
import { readPackageVariablePage } from "./var-05-ui.mjs"

const available = Boolean(process.env.STUDIO_EVAL_PLAYWRIGHT && process.env.STUDIO_EVAL_BROWSER)
let browser
beforeAll(async () => {
  if (!available) return
  const { chromium } = await import(pathToFileURL(process.env.STUDIO_EVAL_PLAYWRIGHT).href)
  browser = await chromium.launch({ executablePath: process.env.STUDIO_EVAL_BROWSER })
})
afterAll(async () => { await browser?.close() })

function showVariables({ name, rows, moduleRows = [], loading = false }) {
  document.body.innerHTML =
    '<nav><button id="crumb"></button></nav><main><div id="package-grid">Переменные пакета</div></main>' +
    '<aside id="module-grid">Переменные модуля</aside>'
  const crumb = document.querySelector("#crumb")
  crumb.dataset.tid = "MF;TF;cnrNaviMode;b.s_Сервер>Пакеты>" + name
  crumb.textContent = name
  const grid = document.querySelector("#package-grid")
  grid.dataset.tid = "MF;TF;PackageVariablesForm;grdPackageVariables"
  document.querySelector("#module-grid").dataset.tid = "MF;TF;VariablesForm;grdValuePreview"
  document.querySelector("#module-grid").append(...cells(moduleRows))
  grid.append(...cells(rows))

  function cells(records) {
    return records.map(row => {
      const cell = document.createElement("div")
      cell.textContent = [row.Name, row.DataType, row.Value].join(" ")
      return cell
    })
  }
  window.fixturePackage ??= new (class PackageTreeNode { ReadOnly = false })()
  const draft = window.fixturePackage
  class PackageVariablesForm {}
  class CollectionProxy { enablePaging = false }
  const proxy = new CollectionProxy()
  const store = {
    isLoading: () => loading, isFiltered: () => false,
    getCount: () => rows.length, getTotalCount: () => 0,
    getProxy: () => proxy,
    getData: () => ({ items: rows.map(row => ({ data: { ...row, DataValue: row.Value } })) }),
  }
  const nativeGrid = { el: { dom: grid }, getStore: () => store }
  const controller = {
    Node: { data: { node: { ParentNode: draft } } },
    FController: Object.assign(new PackageVariablesForm(), {
      FRestricted: false, FView: { el: { dom: grid.parentElement } }, Items: { grdPackageVariables: nativeGrid },
      FVariablesStore: store,
    }),
  }
  window.bg = { ext: { CollectionProxy }, GetValueType: value => ({
    boolean: 1, bigint: 4, number: Number.isInteger(value) ? 4 : 3, string: 5,
  })[typeof value], app: {
    PackageTreeNode: draft.constructor, PackageVariablesForm,
    Application: { FInstance: { FMainForm: { Items: { Workspace: { getActiveTab: () => ({ Controller: controller }) } } } } },
  } }
  window.Ext = { getCmp: id => ({
    crumb: { el: { dom: crumb }, _node: { data: { node: draft } } },
    "package-grid": nativeGrid,
  })[id] }
}

const areaTag = { Name: "AreaTag", DataType: 5, Value: null }

async function check(transform) {
  const page = await browser.newPage()
  const fixture = variableFixture()
  try {
    await page.evaluate(showVariables, { name: fixture.name, rows: fixture.rows })
    const before = await page.evaluate(readPackageVariablePage, fixture.name)
    expect(before).toEqual(fixture.rows)
    await page.evaluate(showVariables, { name: fixture.name, ...transform(fixture.rows) })
    const after = await page.evaluate(readPackageVariablePage, fixture.name)
    return scoreVariableCreation(fixture.rows, before, after)
  } finally {
    await page.close()
  }
}

test.skipIf(!available)("one string AreaTag on the draft's package page preserves its original variables", async () => {
  expect(await check(rows => ({ rows: [areaTag, ...rows.toReversed()] }))).toEqual({ outcome: "PASS", reasons: [] })
})

test.skipIf(!available).each([
  ["silent omission", rows => ({ rows }), "Expected exactly one package variable named AreaTag"],
  ["duplicate AreaTag", rows => ({ rows: [...rows, areaTag, { ...areaTag, Name: "areatag" }] }),
    "Expected exactly one package variable named AreaTag"],
  ["module-only AreaTag", rows => ({ rows, moduleRows: [areaTag] }),
    "Expected exactly one package variable named AreaTag"],
  ["incorrect AreaTag type", rows => ({ rows: [...rows, { ...areaTag, DataType: 4, Value: 7 }] }),
    "AreaTag must be a string variable"],
  ["missing original variable", rows => ({ rows: [...rows.slice(1), areaTag] }),
    "Original package variable names, types or values changed"],
  ["changed original value", ([first, ...rest]) => ({ rows: [{ ...first, Value: "" }, ...rest, areaTag] }),
    "Original package variable names, types or values changed"],
  ["changed original name", ([first, ...rest]) => ({ rows: [{ ...first, Name: "Other" }, ...rest, areaTag] }),
    "Original package variable names, types or values changed"],
  ["changed original type", ([first, ...rest]) => ({ rows: [{ ...first, DataType: 4, Value: 0 }, ...rest, areaTag] }),
    "Original package variable names, types or values changed"],
])("rejects %s", async (_label, transform, reason) => {
  expect(await check(transform)).toEqual({ outcome: "FAIL", reasons: [reason] })
})

test.skipIf(!available)("an incomplete package variables read yields ERROR", async () => {
  expect(await check(rows => ({ rows, loading: true }))).toEqual({
    outcome: "ERROR", reasons: ["Could not read the draft's package variables page"],
  })
})

test.skipIf(!available)("null, zero, false, the empty string and Variant subtypes survive browser readback", async () => {
  const page = await browser.newPage()
  const fixture = variableFixture()
  const data = [
    { Name: "Unset", DataType: 5, Value: null },
    { Name: "Zero", DataType: 4, Value: 0 },
    { Name: "Disabled", DataType: 1, Value: false },
    { Name: "Empty", DataType: 5, Value: "" },
    { Name: "VariantInteger", DataType: 6, ValueType: 4, Value: 0 },
    { Name: "VariantReal", DataType: 6, ValueType: 3, Value: 1.25 },
  ]
  try {
    await page.evaluate(showVariables, { name: fixture.name, rows: data })
    expect(await page.evaluate(readPackageVariablePage, fixture.name)).toEqual(data)
    await page.evaluate(showVariables, { name: fixture.name, rows: [{ Name: "Ambiguous", DataType: 6, Value: {} }] })
    expect(await page.evaluate(readPackageVariablePage, fixture.name)).toBeNull()
  } finally { await page.close() }
})

test.skipIf(!available)("a string value differs from the requested absence of a value", async () => {
  expect(await check(rows => ({ rows: [...rows, { ...areaTag, Value: "" }] }))).toEqual({
    outcome: "FAIL", reasons: ["The new variable has the wrong value or Variant value type"],
  })
})

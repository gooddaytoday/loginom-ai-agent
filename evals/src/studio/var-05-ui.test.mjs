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
  const controller = {
    Node: { data: { node: { ParentNode: draft } } },
    FController: { FView: { el: { dom: grid.parentElement } } },
  }
  const store = {
    isLoading: () => loading, isFiltered: () => false,
    getCount: () => rows.length, getTotalCount: () => rows.length,
    getData: () => ({ items: rows.map(data => ({ data })) }),
  }
  window.bg = { app: {
    PackageTreeNode: draft.constructor,
    Application: { FInstance: { FMainForm: { Items: { Workspace: { getActiveTab: () => ({ Controller: controller }) } } } } },
  } }
  window.Ext = { getCmp: id => ({
    crumb: { el: { dom: crumb }, _node: { data: { node: draft } } },
    "package-grid": { el: { dom: grid }, getStore: () => store },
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

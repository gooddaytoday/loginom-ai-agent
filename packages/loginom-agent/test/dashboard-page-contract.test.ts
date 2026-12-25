import { expect, test } from "bun:test"
import { Schema } from "effect"
import { DashboardPageInput, dashboardPageMarker, readDashboardPage } from "../src/dashboard-page-contract"

const accepts = Schema.is(DashboardPageInput)
const chart = { title: "Выручка", kind: "bars", source: "read-regions", category: "Region", values: ["Amount"] }

test("a page is described by operations and columns, without a place for a number", () => {
  expect(accepts({ title: "Продажи" })).toBe(true)
  expect(accepts({ title: "Продажи", charts: [chart], table: { source: "read-regions" } })).toBe(true)
  expect(accepts({ title: " " })).toBe(false)
  expect(accepts({ title: "Продажи", charts: [{ ...chart, values: [] }] })).toBe(false)
  expect(accepts({ title: "Продажи", charts: [{ ...chart, kind: "pie" }] })).toBe(false)
  expect(accepts({ title: "Продажи", charts: Array(5).fill(chart) })).toBe(false)
})

test("the card reads only a complete record of a written page", () => {
  const record = { version: 1, path: "dashboard.html", title: "Продажи", partial: false, created: true, sha256: "00" }
  expect(readDashboardPage({ [dashboardPageMarker]: record })).toEqual(record as never)
  expect(readDashboardPage({ [dashboardPageMarker]: { ...record, path: "" } })).toBeUndefined()
  expect(readDashboardPage({})).toBeUndefined()
  expect(readDashboardPage(undefined)).toBeUndefined()
})

import { expect, test } from "bun:test"
import { importSourceLabel, uploadName } from "./import-source-label"

const digest = "1831b4c8e3452f343355299cb54bd1cb9b71c391203d34846e316e4ac7bd6495"

test("an uploaded file is called by its own name", () => {
  expect(importSourceLabel(`/analyst/${digest}-0-sales.csv`)).toBe("sales.csv")
  expect(uploadName(`Sales (${digest}-12-sales.csv)`)).toBe("Sales (sales.csv)")
})

test("other names and paths stay as they are", () => {
  expect(importSourceLabel("/analyst/data/sales.csv")).toBe("/analyst/data/sales.csv")
  expect(uploadName("2026-1-plan.csv")).toBe("2026-1-plan.csv")
})

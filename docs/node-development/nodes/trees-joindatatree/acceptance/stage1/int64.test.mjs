import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

test("the Stage 1 JSON preserves exact Int64 values and their schema type", () => {
  const { cases } = JSON.parse(readFileSync(new URL("./expected.json", import.meta.url), "utf8"))
  const exactPath = "/Root/Backup/Target/id"
  const roundedValue = BigInt(JSON.parse("9007199254740993"))

  for (const name of ["r01-keep-root", "r01-skip-root", "r02-collision"]) {
    const { schema, values } = cases[name].output
    const valuesByPath = new Map(values)
    const value = valuesByPath.get(exactPath)

    assert.equal(value, "9007199254740993", name)
    assert.notEqual(BigInt(value), roundedValue, name)
    assert.equal(schema.find((field) => field.path === exactPath).type, "integer", name)
    assert.equal(valuesByPath.get("/Root/Target/id"), 1, name)
  }
})

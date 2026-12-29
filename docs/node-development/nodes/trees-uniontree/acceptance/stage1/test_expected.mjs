import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const inputs = {
  "frozen expected.json": () => readFileSync(new URL("./expected.json", import.meta.url), "utf8"),
  "generated oracle JSON": () =>
    execFileSync("python3", [fileURLToPath(new URL("./oracle.py", import.meta.url))], { encoding: "utf8" }),
}

for (const [source, read] of Object.entries(inputs)) {
  test(`${source} preserves Int64 across JSON.parse`, () => {
    const { runs } = JSON.parse(read())
    for (const name of ["r01-r02", "r01-empty", "r02-replace"]) {
      const { schema, values } = runs[name]
      const details = schema.children.find((field) => field.name === "details")
      assert.equal(details.children.find((field) => field.name === "rank").type, "integer", name)
      assert.equal(values[0].details.rank, "9007199254740993", name)
      assert.notEqual(BigInt(values[0].details.rank), 9007199254740992n, name)
      assert.equal(values[1].details.rank, 0, name)
      assert.equal(values[1].tag_1, 100, name)
    }
  })
}

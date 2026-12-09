import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { extractPackage } from "../src/package-docs/extract"

const fixtures = join(import.meta.dir, "fixtures/package-docs")

test("Node extraction matches the saved Python structure of a Cyrillic two-node package", async () => {
  const source = join(fixtures, "demo.lgp")
  const before = createHash("sha256").update(await readFile(source)).digest("hex")
  const expected: Awaited<ReturnType<typeof extractPackage>> = await Bun.file(join(fixtures, "structure.json")).json()
  expect(await extractPackage(source)).toEqual(expected)
  expect(createHash("sha256").update(await readFile(source)).digest("hex")).toBe(before)
})

test("native Calculator expressions retain their name, data type and exact formula", async () => {
  const structure = await extractPackage(join(fixtures, "edit-source.lgp"))
  const calculator = structure.modules[0].workflow_nodes.find((node) => node.guid === "9cfc49f4-987a-43bf-920f-5f2b81f0b893")
  expect(calculator?.settings_main.Expressions).toBe(JSON.stringify([
    { Name: "amount_double", DataType: "dtFloat", Expression: "amount * 2" },
  ]))
})

test("nested workflows match the frozen Python structure, identities and statistics", async () => {
  const expected: Awaited<ReturnType<typeof extractPackage>> = await Bun.file(join(fixtures, "nested.structure.json")).json()
  expect(await extractPackage(join(fixtures, "nested.lgp"))).toEqual(expected)
})

test("ZIP member case and backslash names preserve the Python structure", async () => {
  const expected: Awaited<ReturnType<typeof extractPackage>> = await Bun.file(join(fixtures, "aliases.structure.json")).json()
  expect(await extractPackage(join(fixtures, "aliases.lgp"))).toEqual(expected)
})

test("statistics and graph include descendants beyond the former two-level limit", async () => {
  const structure = await extractPackage(join(fixtures, "deep.lgp"))
  expect(structure.stats).toEqual({ modules: 1, notes: 0, nodes: 8, submodels: 3,
    programming_nodes: 2, reference_nodes: 1, derived_nodes: 1 })
  expect(structure.modules[0].stats.nesting_depth).toBe(4)
  const node = structure.modules[0].submodels[0].submodels[0].submodels[0].workflow_nodes[0]
  expect(node.engine_type).toBe("TBGJavaScript")
  expect(node.path).toBe("Unit_0/Вложенная модель/Ещё глубже/Третий уровень")
})

test("an indexed module without Unit.xml fails rather than returning an incomplete package structure", async () => {
  await expect(extractPackage(join(fixtures, "missing-unit.lgp"))).rejects.toThrow("PACKAGE_DOCS_UNIT_MISSING")
})

test("annotations preserve direct text, attributes, deduplication and nested note counts", async () => {
  const expected: Awaited<ReturnType<typeof extractPackage>> = await Bun.file(join(fixtures, "notes.structure.json")).json()
  expect(await extractPackage(join(fixtures, "notes.lgp"))).toEqual(expected)
})

test("external references retain names, display names, paths and XML order", async () => {
  const expected: Awaited<ReturnType<typeof extractPackage>> = await Bun.file(join(fixtures, "references.structure.json")).json()
  expect(await extractPackage(join(fixtures, "references.lgp"))).toEqual(expected)
})

test("visualizers keep their identities and labels without affecting workflow statistics", async () => {
  const expected: Awaited<ReturnType<typeof extractPackage>> = await Bun.file(join(fixtures, "views.structure.json")).json()
  expect(await extractPackage(join(fixtures, "views.lgp"))).toEqual(expected)
})

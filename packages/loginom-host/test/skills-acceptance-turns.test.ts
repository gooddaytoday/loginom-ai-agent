import { expect, test } from "bun:test"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

test("the local edit case preserves its fixture and verification through schema decode", async () => {
  const { decodeAcceptanceCorpus } = await import("../script/skills-acceptance/corpus")
  const { acceptanceTurns } = await import("../script/skills-acceptance/turns.mjs")
  const corpus = decodeAcceptanceCorpus(await Bun.file(new URL("./fixtures/skills-routing/cases.json", import.meta.url)).json())
  const testcase = corpus.cases.find(item => item.id === "scenario-edit-local")!
  expect(testcase).toBeDefined()
  expect(testcase.fixture).toBe("edit_lgp")
  expect(acceptanceTurns(testcase)).toMatchObject([{
    fixture: "edit_lgp",
    input: "external-text-path",
    scenario: true,
    verification: "local-calculator",
    expected: { profile: "loginom-automation" },
  }])
})

test("both adapters stage the case resources from their original fixtures", async () => {
  const { acceptanceTurns, prepareAcceptanceInputs } = await import("../script/skills-acceptance/turns.mjs")
  const corpus = await Bun.file(new URL("./fixtures/skills-routing/cases.json", import.meta.url)).json()
  const fixtures: Record<string, string> = Object.fromEntries(Object.entries(corpus.fixtures).map(([key, file]) => [key, resolve(import.meta.dir, "../../..", file as string)]))
  expect(fixtures.edit_lgp, "confirmed edit fixture must be registered in cases.json").toBeDefined()
  expect(new Bun.CryptoHasher("sha256").update(await Bun.file(fixtures.edit_lgp!).bytes()).digest("hex")).toBe(
    (await Bun.file(new URL("./fixtures/skills-routing/fixtures/edit-source.provenance.json", import.meta.url)).json()).sha256,
  )
  const root = await mkdtemp(join(tmpdir(), "loginom-routing-input-"))
  try {
    await mkdir(join(root, "input"))
    const paths = Object.fromEntries(["lgp", "csv", "text"].map(key => [key, join(root, "input", key)]))
    for (const id of ["scenario-edit-local", "scenario-create-path", "text-read"]) {
      const testcase = corpus.cases.find((item: { id: string }) => item.id === id)
      await prepareAcceptanceInputs(acceptanceTurns(testcase), fixtures, paths)
      const key = id === "scenario-create-path" ? "csv" : id === "text-read" ? "text" : "lgp"
      const source = key === "lgp" ? fixtures[testcase.fixture ?? "lgp"] : fixtures[key]
      expect(await Bun.file(paths[key]!).bytes()).toEqual(await Bun.file(source).bytes())
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("path turns bind their real source and scope CLI permission to its directory", async () => {
  const { acceptanceTurns, acceptanceInputPath, acceptanceCliPermission } = await import("../script/skills-acceptance/turns.mjs")
  const corpus = await Bun.file(new URL("./fixtures/skills-routing/cases.json", import.meta.url)).json()
  const paths = { csv: "/input/sales.csv", text: "/input/read.txt", lgp: "/input/source.lgp" }
  for (const [id, expected] of [["scenario-create-path", [paths.csv]], ["text-read", [paths.text]],
    ["scenario-edit-local", [paths.lgp]]] as const) {
    const testcase = corpus.cases.find((item: { id: string }) => item.id === id)
    const turns = acceptanceTurns(testcase)
    expect(turns.map(turn => acceptanceInputPath(turn, paths))).toEqual([...expected])
    for (const turn of turns) expect(acceptanceCliPermission(testcase, acceptanceInputPath(turn, paths))).toEqual(
      ["text-read", "scenario-edit-local"].includes(id)
        ? { permission: { external_directory: { "/input/*": "allow" } } } : {})
  }
})

test("the text path answer requires the exact Read value", async () => {
  const { verifyLocalFileAnswer } = await import("../script/skills-acceptance/receipts.mjs")
  const path = "/workspace/changed.lgp"
  const read = [{ tool: "read", state: { status: "completed", input: { filePath: path } } }]
  expect(() => verifyLocalFileAnswer("text-read", read, path, "PATH-74-АБВ-37")).not.toThrow()
  expect(() => verifyLocalFileAnswer("text-read", read, path, "37")).toThrow()
  expect(() => verifyLocalFileAnswer("text-read", read, "/foreign", "PATH-74-АБВ-37")).toThrow()
})

test("local edit preserves source node IDs and exact link endpoints", async () => {
  const { verifyPreservedGraph } = await import("../script/skills-acceptance/receipts.mjs")
  const source = { modules: [{ workflow_nodes: [{ guid: "source" }, { guid: "calc" }], links: [
    { source_node_guid: "source", source_port_guid: "out", target_node_guid: "calc", target_port_guid: "in" }] }] }
  expect(() => verifyPreservedGraph(source, structuredClone(source), "calc")).not.toThrow()
  expect(() => verifyPreservedGraph(source, source, "replacement")).toThrow()
  expect(() => verifyPreservedGraph(source, { modules: [{ workflow_nodes: [{ guid: "calc" }], links: [] }] }, "calc")).toThrow()
  expect(() => verifyPreservedGraph(source, { modules: [{ ...source.modules[0], links: [] }] }, "calc")).toThrow()
})

test.each([
  { id: "scenario-create-path", input: "csv-path", profile: "loginom-automation", scenario: true },
  { id: "text-read", input: "text-path", profile: "default", scenario: false },
])("$id routes a text-only path through its expected profile", async (expected) => {
  const { acceptanceTurns } = await import("../script/skills-acceptance/turns.mjs")
  const corpus = await Bun.file(new URL("./fixtures/skills-routing/cases.json", import.meta.url)).json()
  const testcase = corpus.cases.find((item: { id: string }) => item.id === expected.id)
  expect(testcase).toBeDefined()
  expect(acceptanceTurns(testcase)).toMatchObject([{ input: expected.input, scenario: expected.scenario,
    expected: { profile: expected.profile } }])
})

test("a modification uses the saved package on the second turn, without attaching CSV again", async () => {
  const { acceptanceTurns } = await import("../script/skills-acceptance/turns.mjs")
  const corpus = await Bun.file(new URL("./fixtures/skills-routing/cases.json", import.meta.url)).json()
  const testcase = corpus.cases.find((item: { id: string }) => item.id === "scenario-modify")
  const turns = acceptanceTurns(testcase)
  expect(turns).toHaveLength(2)
  expect(turns[0].input).toBe("csv-attachment")
  expect(turns[0].verification).toBe("import")
  expect(turns[1].prompt).toBe(testcase.prompt)
  expect(turns[1].input).toBe("own-created-server-package")
  expect(turns[1].verification).toBe("calculator")
  expect(turns.every((turn) => turn.scenario && turn.expected.profile === "loginom-automation")).toBe(true)
})

test("execution reuses the saved source on a separate automation turn", async () => {
  const { acceptanceTurns } = await import("../script/skills-acceptance/turns.mjs")
  const corpus = await Bun.file(new URL("./fixtures/skills-routing/cases.json", import.meta.url)).json()
  const testcase = corpus.cases.find((item: { id: string }) => item.id === "scenario-execute-save")
  const turns = acceptanceTurns(testcase)
  expect(turns).toHaveLength(2)
  expect(turns[0].input).toBe("csv-attachment")
  expect(turns[0].verification).toBe("import")
  expect(turns[1].input).toBe("own-created-server-package")
  expect(turns[1].verification).toBe("execution")
})

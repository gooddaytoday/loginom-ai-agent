import { expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const root = new URL("../skills/loginom-automation/", import.meta.url)
const skill = await Bun.file(new URL("SKILL.md", root)).text()

test("automation entry explains where to look for task files", () => {
  const fileScope = "Look for task files only in the working directory and at exact paths from the request."
  expect(skill).toContain(fileScope)
  expect(skill).toContain("In the CLI, `glob`, `read`, and `list` outside the working directory are rejected and terminate the run.")
  expect(skill).toContain("Base directory for this skill")
  expect(skill.indexOf(fileScope)).toBeLessThan(skill.indexOf("If the user explicitly asks to upload the complete attachment first"))
  const baseDirPos = skill.indexOf("Base directory for this skill")
  const studioHeadingPos = skill.indexOf("## Studio Operations")
  expect(baseDirPos).toBeGreaterThan(-1)
  expect(studioHeadingPos).toBeGreaterThan(baseDirPos)
})

test("SKILL.md links all 12 Studio domain index files above the node table", async () => {
  const indices = [
    "references/studio/index-storage.md",
    "references/studio/index-packages-modules.md",
    "references/studio/index-scenario.md",
    "references/studio/index-preview.md",
    "references/studio/index-visualizers-table-cube.md",
    "references/studio/index-visualizers-charts-ml.md",
    "references/studio/index-variables.md",
    "references/studio/index-connections-db.md",
    "references/studio/index-connections-services.md",
    "references/studio/index-scheduler.md",
    "references/studio/index-collaboration.md",
    "references/studio/index-admin-workspace.md",
  ]
  const sampleNotePos = skill.indexOf("at most 10 files")
  expect(sampleNotePos).toBeGreaterThan(-1)
  expect(sampleNotePos).toBeLessThan(skill.indexOf("## Node Selection"))
  for (const indexPath of indices) {
    expect(skill).toContain(`(${indexPath})`)
    expect(await Bun.file(new URL(indexPath, root)).exists()).toBe(true)
  }
  const actualIndices = (await readdir(new URL("references/studio/", root)))
    .filter((name) => name.startsWith("index-") && name.endsWith(".md"))
    .map((name) => `references/studio/${name}`)
    .toSorted()
  expect(actualIndices).toEqual(indices.toSorted())
})

test("row filter routing includes both registered modes without growing its row", () => {
  const row = skill.split("\n").find((line) => line.includes("`transform.filter_data`"))
  expect(row).toContain("conditions")
  expect(row).toContain("row_number")
  expect(Buffer.byteLength(row!)).toBeLessThanOrEqual(
    Buffer.byteLength("| Фильтр строк, включая условия из переменных | `transform.filter_data` / conditions | [читать](references/nodes/transform.filter_data.md) |"),
  )
})

test("every installed node handler has one routing row and one bounded reference", async () => {
  // Ask the production registration function, without launching a browser.
  const inventory = Bun.spawnSync([
    process.execPath,
    "--eval",
    `import { createCandidateNodeSupport } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/node-support.mjs", import.meta.url).href)};
     import { NODE_TYPES } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/node-contracts.mjs", import.meta.url).href)};
     console.log(JSON.stringify({registered:Object.keys(NODE_TYPES),handlers:[...createCandidateNodeSupport({targetOrigin:"https://app.loginom.ai",targetBuild:"7.4.2"}).nodeApplyHandlers.keys()]}));`,
  ])
  expect(inventory.exitCode, inventory.stderr.toString()).toBe(0)
  const { handlers, registered }: { handlers: string[]; registered: string[] } = JSON.parse(inventory.stdout.toString())
  const references = [...skill.matchAll(/^\|.*\[([^\]]+)\]\((references\/nodes\/([\w.-]+)\.md)\).*\|$/gm)]
  // A recipe uses existing handlers; it does not add a node type or handler.
  const rows = references.filter((row) => row[1] !== "recipe")
  expect(rows.map((row) => row[3]).toSorted()).toEqual(handlers.toSorted())
  expect((await readdir(new URL("references/nodes/", root))).filter(name => name !== "README.md").toSorted()).toEqual(
    references.map((row) => `${row[3]}.md`).toSorted(),
  )
  for (const row of rows) {
    expect(registered).toContain(row[3])
    expect(row[0]).toContain(`\`${row[3]}\``)
  }
  for (const row of references) {
    const node = Bun.file(new URL(row[2], root))
    expect(await node.exists(), fileURLToPath(new URL(row[2], root))).toBe(true)
    expect(node.size, row[3]).toBeLessThanOrEqual(6_000)
    expect((await node.text()).trim().length).toBeGreaterThan(0)
  }
})

test("node paths are usable beyond the sampled SkillTool resource list", () => {
  expect(skill).toContain("Base directory for this skill")
  expect(skill).toContain("The resource list")
  expect(skill).toContain("literally")
  expect(skill).toContain("references/nodes/")
})

test('node selection preserves the standard-node restriction', () => {
  expect(skill).toContain('Use the specified native nodes and modes below without substituting Calculator («Калькулятор») or JavaScript')
})

test("final message leaves package cleanup to the host and never links server paths", () => {
  const finish = skill.slice(skill.indexOf("## Completion"))
  // The host closes the saved package and logs out after the answer; no tool does it.
  expect(finish).toContain("«Пакет сохранён; закрытие и выход выполнит приложение»; otherwise say the same in the user's language.")
  expect(finish).toContain("do not say the package will remain open")
  // Export results carry artifact_id/destination, not a download URL.
  expect(finish).toMatch(/Write the server path in `code` and avoid a «Скачать»\s+\(Download\) link or a Markdown link/)
})

test("the final report uses results collected before saving", () => {
  const finish = skill.slice(skill.indexOf("## Completion"))
  expect(finish).toContain("Match each requested result to the executed node and the output you read")
  expect(finish).toContain("Report results and limitations")
  expect(finish).toContain("Collect values for the report before Save")
  expect(finish).toContain("After Save, use verified receipts and exports")
})

test("node operations run serially in one browser session", () => {
  expect(skill).toMatch(/Wait for terminal status\s+through `loginom_dock_node_wait`/)
  expect(skill).toContain("even for independent nodes")
})

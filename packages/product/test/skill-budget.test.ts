import { expect, test } from "bun:test"
import { readdir, realpath, stat } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../skills/loginom-automation/", import.meta.url))
const linkPattern = /\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g
const externalScheme = /^(?:https?:|viking:|mailto:|#)/i
// Non-tool identifiers starting with dock_: UI placement enum value (preview-panel.md)
// and JSON receipt advice kind (references/workflow.md).
const NON_TOOL_DOCK_IDENTIFIERS = new Set(["dock_bottom", "dock_saved_package_state"])

function loadRegisteredDockTools(): { studioTools: string[]; knownTools: string[] } {
  const registryUrl = new URL("../../loginom-runtime/client/lib/studio-ops/registry.mjs", import.meta.url).href
  const catalogUrl = new URL("../../loginom-host/src/dock-catalog.ts", import.meta.url).href
  const inventory = Bun.spawnSync([
    process.execPath,
    "--eval",
    `import { STUDIO_OPS } from ${JSON.stringify(registryUrl)};
     import { dockBootstrapTools } from ${JSON.stringify(catalogUrl)};
     const studioTools = STUDIO_OPS.map((op) => op.tool.name);
     const coreTools = [
       "dock_prepare",
       "dock_diagnostics",
       "dock_clipboard_transfer",
       "dock_ui_action",
       "dock_artifact_upload",
       "dock_artifact_verify",
     ];
     const knownTools = [...new Set([...studioTools, ...dockBootstrapTools(true).map((tool) => tool.name), ...coreTools])];
     console.log(JSON.stringify({ studioTools, knownTools }));`,
  ])
  expect(inventory.exitCode, inventory.stderr.toString()).toBe(0)
  return JSON.parse(inventory.stdout.toString())
}

async function reachableMarkdownFiles(directory: string) {
  const visited = new Set<string>()
  const queue = ["SKILL.md"]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    const markdown = join(directory, current)
    const body = await Bun.file(markdown).text()
    for (const link of body.matchAll(linkPattern)) {
      const target = link[1] ?? link[2]
      if (externalScheme.test(target)) continue
      const path = decodeURIComponent(target.split(/[?#]/)[0])
      if (!path || /^(?:[/\\]|[a-z][a-z\d+.-]*:)/i.test(path)) continue
      const absolute = resolve(dirname(markdown), path)
      if (!absolute.startsWith(directory + sep)) continue
      const actual = await realpath(absolute)
      if (!actual.startsWith(directory + sep) || !(await stat(actual)).isFile()) continue
      const next = relative(directory, actual).replaceAll(sep, "/")
      if (next.endsWith(".md") && !visited.has(next)) queue.push(next)
    }
  }
  return visited
}

test("loginom-automation SKILL.md fits the 19 000 byte budget", () => {
  expect(Bun.file(join(root, "SKILL.md")).size).toBeLessThanOrEqual(19_000)
})

test("Studio references fit the 6 000 byte budget and have no slash placeholders", async () => {
  for await (const name of new Bun.Glob("references/studio/*.md").scan(root)) {
    const reference = Bun.file(join(root, name))
    expect(reference.size, name).toBeLessThanOrEqual(6_000)
    expect(await reference.text(), name).not.toMatch(/\$(?:[1-9][0-9]*|ARGUMENTS)\b/)
  }
})

test("skill markdown links resolve to files inside the skill", async () => {
  const directory = await realpath(root)
  const references = (await readdir(join(directory, "references"), { recursive: true }))
    .filter((name) => name.endsWith(".md"))
    .map((name) => join("references", name))
  for (const name of ["SKILL.md", ...references]) {
    const markdown = join(directory, name)
    const body = await Bun.file(markdown).text()
    // Match the link syntax and external schemes accepted by verifyBundledSkills.
    for (const link of body.matchAll(linkPattern)) {
      const target = link[1] ?? link[2]
      if (externalScheme.test(target)) continue
      const path = decodeURIComponent(target.split(/[?#]/)[0])
      const message = `${name}: ${target}`
      expect(path, message).not.toMatch(/^(?:[/\\]|[a-z][a-z\d+.-]*:)/i)
      const absolute = resolve(dirname(markdown), path)
      expect(absolute, message).toStartWith(directory + sep)
      const actual = await realpath(absolute)
      expect(actual, message).toStartWith(directory + sep)
      expect((await stat(actual)).isFile(), message).toBe(true)
    }
  }
})

test("every Studio reference is transitively reachable from SKILL.md", async () => {
  const directory = await realpath(root)
  const reachable = await reachableMarkdownFiles(directory)
  const orphans = []
  for await (const name of new Bun.Glob("references/studio/*.md").scan(directory)) {
    const normalized = name.replaceAll(sep, "/")
    if (!reachable.has(normalized)) orphans.push(normalized)
  }
  expect(orphans.toSorted()).toEqual([])
})

test("every registered STUDIO_OPS tool is mentioned in a reachable skill document", async () => {
  const directory = await realpath(root)
  const reachable = await reachableMarkdownFiles(directory)
  const { studioTools } = loadRegisteredDockTools()
  const mentioned = new Set<string>()
  for (const name of reachable) {
    const body = await Bun.file(join(directory, name)).text()
    for (const match of body.matchAll(/(?:loginom_)?(dock_[a-z0-9_]+)\b/g)) {
      mentioned.add(match[1])
    }
  }
  const missing = studioTools.filter((tool) => !mentioned.has(tool)).toSorted()
  expect(missing).toEqual([])
})

test("skill documents only reference existing dock_* tools", async () => {
  const directory = await realpath(root)
  const { knownTools } = loadRegisteredDockTools()
  const knownSet = new Set(knownTools)
  const references = (await readdir(join(directory, "references"), { recursive: true }))
    .filter((name) => name.endsWith(".md"))
    .map((name) => join("references", name))
  for (const name of ["SKILL.md", ...references]) {
    const body = await Bun.file(join(directory, name)).text()
    for (const match of body.matchAll(/(?:loginom_)?(dock_[a-z0-9_]+)(\*)?/g)) {
      const token = match[1]
      const wildcard = match[2]
      if (NON_TOOL_DOCK_IDENTIFIERS.has(token)) continue
      if (wildcard === "*") {
        expect(knownTools.some((tool) => tool.startsWith(token)), `${name}: ${token}*`).toBe(true)
        continue
      }
      expect(knownSet.has(token), `${name}: ${token}`).toBe(true)
    }
  }
})

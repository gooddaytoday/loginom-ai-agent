import assert from "node:assert/strict"
import test from "node:test"
import { checkBundledSkills } from "./windows-sidecar-smoke.mjs"

const resources = "C:\\lab\\run\\installed\\resources\\loginom"

const names = ["loginom-automation", "package-docs"]

const manifest = { files: names.map((name) => ({ path: `skills/${name}/SKILL.md` })) }

// What the service shows for each installed SKILL.md: the body after the frontmatter. package-docs is installed with
// CRLF line ends, which the body keeps.
const bodies = { "loginom-automation": "# loginom-automation\n", "package-docs": "# package-docs\r\n" }

const files = {
  "loginom-automation": `---\nname: loginom-automation\ndescription: Automate Loginom\n---\n${bodies["loginom-automation"]}`,
  "package-docs": `---\r\nname: package-docs\r\ndescription: Package documentation\r\n---\r\n${bodies["package-docs"]}`,
}

const installed = (name) => files[name]

const skill = (name, path = `${resources}\\skills\\${name}\\SKILL.md`) => ({
  id: name,
  name,
  path,
  content: bodies[name] ?? `# ${name}\n`,
})

const catalog = names.map((name) => skill(name))

const virtual = skill("package-docs", "skill://package-docs/SKILL.md")

test("the service's catalog has exactly the installed manifest's skills from the installed directory", () => {
  assert.deepEqual(checkBundledSkills(manifest, [...catalog].reverse(), resources, installed), {
    expected: names,
    actual: names,
  })
  assert.deepEqual(
    checkBundledSkills(manifest, catalog, resources.toUpperCase().replaceAll("\\", "/") + "/", installed).actual,
    names,
  )
  assert.throws(() => checkBundledSkills(manifest, [], resources, installed))
  assert.throws(() => checkBundledSkills(manifest, catalog.slice(0, 1), resources, installed))
  assert.throws(() => checkBundledSkills(manifest, [catalog[0], catalog[0]], resources, installed))
  assert.throws(() => checkBundledSkills(manifest, [...catalog, skill("unexpected")], resources, installed))
  assert.throws(() => checkBundledSkills({ files: manifest.files.slice(1) }, catalog.slice(1), resources, installed))
})

test("package-docs comes under its virtual path with the body of its installed SKILL.md", () => {
  assert.deepEqual(checkBundledSkills(manifest, [catalog[0], virtual], resources, installed).actual, names)
  // OpenCode's own skills also have virtual paths; they are not bundled ones.
  const opencode = skill("opencode", "skill://opencode/SKILL.md")
  assert.deepEqual(checkBundledSkills(manifest, [catalog[0], virtual, opencode], resources, installed).actual, names)
  assert.throws(() =>
    checkBundledSkills(manifest, [catalog[0], { ...virtual, content: "# other\r\n" }], resources, installed),
  )
  assert.throws(() =>
    checkBundledSkills(manifest, [catalog[0], { ...virtual, content: "# package-docs\n" }], resources, installed),
  )
  assert.throws(() =>
    checkBundledSkills(
      manifest,
      [catalog[0], skill("package-docs", "skill://package-docs/other.md")],
      resources,
      installed,
    ),
  )
  assert.throws(() => checkBundledSkills(manifest, [...catalog, virtual], resources, installed))
})

test("a changed byte in an installed SKILL.md fails the check under either path", () => {
  const changed = (name) =>
    name === "package-docs" ? files[name].replace("# package-docs", "# packagE-docs") : installed(name)
  for (const docs of [catalog[1], virtual])
    assert.throws(() => checkBundledSkills(manifest, [catalog[0], docs], resources, changed))
  assert.throws(() => checkBundledSkills(manifest, catalog, resources, () => undefined))
})

test("a user's or built-in skill of the same name does not stand in for an installed one", () => {
  for (const path of [
    "C:\\Users\\user\\.config\\loginom-ai-agent\\skills\\package-docs\\SKILL.md",
    "C:\\lab\\run\\installed\\resources\\loginom-copy\\skills\\package-docs\\SKILL.md",
  ])
    assert.throws(() => checkBundledSkills(manifest, [catalog[0], skill("package-docs", path)], resources, installed))
  assert.throws(() => checkBundledSkills(manifest, [catalog[0], { ...catalog[1], content: " " }], resources, installed))
  assert.throws(() =>
    checkBundledSkills(
      manifest,
      [catalog[0], skill("package-docs", `${resources}\\skills\\other\\SKILL.md`)],
      resources,
      installed,
    ),
  )
  const user = skill("own-skill", "C:\\Users\\user\\.config\\loginom-ai-agent\\skills\\own-skill\\SKILL.md")
  assert.deepEqual(checkBundledSkills(manifest, [...catalog, user], resources, installed).actual, names)
})

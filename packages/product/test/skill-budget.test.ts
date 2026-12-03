import { expect, test } from "bun:test"
import { readdir, realpath, stat } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../skills/loginom-automation/", import.meta.url))

test("loginom-automation SKILL.md fits the 45 000 byte budget", () => {
  expect(Bun.file(join(root, "SKILL.md")).size).toBeLessThanOrEqual(45_000)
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
    for (const link of body.matchAll(/\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g)) {
      const target = link[1] ?? link[2]
      if (/^(?:https?:|viking:|mailto:|#)/i.test(target)) continue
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

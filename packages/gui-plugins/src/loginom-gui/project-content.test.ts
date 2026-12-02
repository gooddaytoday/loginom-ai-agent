import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { addProjectSource, projectSources, readProjectInstructions, saveProjectInstructions } from "./project-content"

test("instructions and sources are stored in the project's working folder", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-project-content-")))

  try {
    const directory = path.join(root, "project")
    const source = path.join(root, "sales.csv")
    await mkdir(directory)
    await writeFile(source, "region;amount\nNorth;1")
    expect(await readProjectInstructions(directory)).toBe("")
    const text = "Сохраняй итоговые таблицы в папку results."
    await saveProjectInstructions({ directory, text })
    expect(await readFile(path.join(directory, "AGENTS.md"), "utf8")).toBe(text)
    expect(await readProjectInstructions(directory)).toBe(text)
    await expect(saveProjectInstructions({ directory, text: "😀".repeat(4097) })).rejects.toThrow()
    expect(await readProjectInstructions(directory)).toBe(text)

    await addProjectSource(directory, source)
    expect(await projectSources(directory)).toEqual(["sales.csv"])
    await writeFile(source, "replacement")
    await expect(addProjectSource(directory, source)).rejects.toMatchObject({ code: "EEXIST" })
    expect(await readFile(path.join(directory, "sales.csv"), "utf8")).toBe("region;amount\nNorth;1")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")("an instructions symlink cannot expose or overwrite another file", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-project-link-")))

  try {
    const directory = path.join(root, "project")
    const target = path.join(root, "outside.md")
    await mkdir(directory)
    await writeFile(target, "outside")
    await symlink(target, path.join(directory, "AGENTS.md"))
    await expect(readProjectInstructions(directory)).rejects.toThrow()
    await saveProjectInstructions({ directory, text: "project" })
    expect(await readProjectInstructions(directory)).toBe("project")
    expect(await readFile(target, "utf8")).toBe("outside")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

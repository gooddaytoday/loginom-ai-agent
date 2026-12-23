import { afterEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { managedFolders } from "./folders-main"
import {
  addProjectDocuments,
  addProjectSource,
  opensAsDocument,
  projectDocument,
  projectSources,
  readProjectInstructions,
  removeProjectDocument,
  replaceProjectDocument,
  saveProjectInstructions,
} from "./project-content"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// A project's folder, files to add from elsewhere, and a bin that moves files aside.
async function workspace() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "loginom-documents-")))
  roots.push(root)
  const directory = path.join(root, "project")
  const binned: string[] = []
  await mkdir(directory)
  await mkdir(path.join(root, "bin"))

  return {
    root,
    directory,
    documents: path.join(directory, "Документы"),
    binned,
    async bin(file: string) {
      await rename(file, path.join(root, "bin", `${binned.length} ${path.basename(file)}`))
      binned.push(path.basename(file))
    },
    refusing(name: string) {
      return async (file: string) => {
        if (path.basename(file) === name) throw new Error("The file is busy")
        await this.bin(file)
      }
    },
    async source(name: string, text: string, folder = "from") {
      const file = path.join(root, folder, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, text)

      return file
    },
  }
}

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

test("several documents are added at once, and a failure of one does not stop the others", async () => {
  const project = await workspace()
  const sales = await project.source("sales.csv", "North;1")
  const rules = await project.source("rules.docx", "rules")

  const refused = await Promise.all(
    [".env", "agents.MD", "Текст для агента"].map((name) => project.source(name, "no")),
  )

  const folder = path.join(project.root, "from", "folder")
  await mkdir(folder)
  const missing = path.join(project.root, "from", "gone.txt")

  expect(
    await addProjectDocuments(project.directory, [sales, ...refused, folder, missing, rules], project.bin),
  ).toEqual([
    { name: "sales.csv", status: "added" },
    { name: ".env", status: "failed", reason: "name" },
    { name: "agents.MD", status: "failed", reason: "name" },
    { name: "Текст для агента", status: "failed", reason: "name" },
    { name: "folder", status: "failed", reason: "notFile" },
    { name: "gone.txt", status: "failed", reason: "unavailable" },
    { name: "rules.docx", status: "added" },
  ])
  expect((await readdir(project.documents)).sort()).toEqual(["rules.docx", "sales.csv"])
  expect(await readFile(path.join(project.documents, "sales.csv"), "utf8")).toBe("North;1")
  expect(await projectSources(project.directory)).toEqual([])
  expect(project.binned).toEqual([])
})

test("documents work in a project created by name", async () => {
  const project = await workspace()
  const directory = await managedFolders(project.root, path.join(project.root, "profile")).project("Продажи")

  expect(await addProjectDocuments(directory, [await project.source("a.txt", "a")], project.bin)).toEqual([
    { name: "a.txt", status: "added" },
  ])
  expect(await readFile(path.join(directory, "Документы", "a.txt"), "utf8")).toBe("a")
})

test("a namesake is replaced and goes to the bin, whatever the case and Unicode form", async () => {
  const project = await workspace()
  await addProjectDocuments(project.directory, [await project.source("Отчёт.csv".normalize("NFD"), "old")], project.bin)
  const next = await project.source("отчёт.CSV".normalize("NFC"), "new", "next")

  expect(await addProjectDocuments(project.directory, [next], project.bin)).toEqual([
    { name: "отчёт.CSV", status: "replaced" },
  ])
  expect(await readdir(project.documents)).toEqual(["отчёт.CSV"])
  expect(await readFile(path.join(project.documents, "отчёт.CSV"), "utf8")).toBe("new")
  expect(project.binned).toEqual(["Отчёт.csv".normalize("NFD")])
})

test("adding the very file that is already a document changes nothing", async () => {
  const project = await workspace()
  await addProjectDocuments(project.directory, [await project.source("a.txt", "a")], project.bin)

  expect(await addProjectDocuments(project.directory, [path.join(project.documents, "a.txt")], project.bin)).toEqual([])
  expect(await readFile(path.join(project.documents, "a.txt"), "utf8")).toBe("a")
  expect(project.binned).toEqual([])
})

test("an old document that cannot be binned stays, and nothing is left behind", async () => {
  const project = await workspace()
  await addProjectDocuments(project.directory, [await project.source("a.txt", "old")], project.bin)

  expect(
    await addProjectDocuments(project.directory, [await project.source("a.txt", "new", "next")], async () => {
      throw new Error("No bin")
    }),
  ).toEqual([{ name: "a.txt", status: "failed", reason: "unavailable" }])
  expect(await readdir(project.documents)).toEqual(["a.txt"])
  expect(await readFile(path.join(project.documents, "a.txt"), "utf8")).toBe("old")
})

test.skipIf(process.platform === "win32")("links are neither added, replaced nor followed", async () => {
  const project = await workspace()
  const file = await project.source("a.txt", "a")
  const link = path.join(project.root, "from", "link.txt")
  await symlink(file, link)

  expect(await addProjectDocuments(project.directory, [link], project.bin)).toEqual([
    { name: "link.txt", status: "failed", reason: "notFile" },
  ])

  // A link that already lies among the documents is not replaced: its removal would bypass the bin.
  await mkdir(project.documents)
  await symlink(file, path.join(project.documents, "b.txt"))
  expect(await addProjectDocuments(project.directory, [await project.source("b.txt", "b", "next")], project.bin)).toEqual(
    [{ name: "b.txt", status: "failed", reason: "unavailable" }],
  )

  const other = await workspace()
  await mkdir(path.join(other.root, "outside"))
  await symlink(path.join(other.root, "outside"), other.documents)
  expect(await addProjectDocuments(other.directory, [file], other.bin)).toEqual([
    { name: "a.txt", status: "failed", reason: "unavailable" },
  ])
  expect(await readdir(path.join(other.root, "outside"))).toEqual([])
})

test("a replacement keeps its own name, and the old document goes to the bin", async () => {
  const project = await workspace()
  await addProjectDocuments(
    project.directory,
    [await project.source("march.csv", "march"), await project.source("april.csv", "old april")],
    project.bin,
  )
  const ref = { directory: project.directory, name: "march.csv" }

  expect(await replaceProjectDocument(ref, await project.source("may.csv", "may"), project.bin)).toEqual({
    name: "may.csv",
    status: "added",
  })
  expect((await readdir(project.documents)).sort()).toEqual(["april.csv", "may.csv"])
  expect(project.binned).toEqual(["march.csv"])

  // The new name is already taken: both the namesake and the replaced document go to the bin.
  expect(
    await replaceProjectDocument(
      { directory: project.directory, name: "may.csv" },
      await project.source("april.csv", "new april", "next"),
      project.bin,
    ),
  ).toEqual({ name: "april.csv", status: "replaced" })
  expect(await readdir(project.documents)).toEqual(["april.csv"])
  expect(await readFile(path.join(project.documents, "april.csv"), "utf8")).toBe("new april")
  expect(project.binned).toEqual(["march.csv", "april.csv", "may.csv"])
})

test("a replacement under the same name, itself, or another document", async () => {
  const project = await workspace()
  await addProjectDocuments(
    project.directory,
    [await project.source("a.txt", "a"), await project.source("b.txt", "b")],
    project.bin,
  )
  const ref = { directory: project.directory, name: "a.txt" }

  expect(await replaceProjectDocument(ref, path.join(project.documents, "a.txt"), project.bin)).toBeNull()
  expect(project.binned).toEqual([])

  expect(await replaceProjectDocument(ref, await project.source("a.txt", "new", "next"), project.bin)).toEqual({
    name: "a.txt",
    status: "replaced",
  })
  expect(await readFile(path.join(project.documents, "a.txt"), "utf8")).toBe("new")

  expect(await replaceProjectDocument(ref, path.join(project.documents, "b.txt"), project.bin)).toEqual({
    name: "b.txt",
    status: "replaced",
  })
  expect(await readdir(project.documents)).toEqual(["b.txt"])
  expect(await readFile(path.join(project.documents, "b.txt"), "utf8")).toBe("b")
  expect(project.binned).toEqual(["a.txt", "a.txt"])
})

test("a refused replacement changes nothing", async () => {
  const project = await workspace()
  await addProjectDocuments(
    project.directory,
    [await project.source("may.csv", "may"), await project.source("april.csv", "april")],
    project.bin,
  )
  const ref = { directory: project.directory, name: "may.csv" }

  expect(await replaceProjectDocument(ref, await project.source(".c", "c"), project.bin)).toEqual({
    name: ".c",
    status: "failed",
    reason: "name",
  })

  // The namesake cannot be binned, for example while it is open in another program.
  const next = await project.source("april.csv", "new april", "next")
  expect(await replaceProjectDocument(ref, next, project.refusing("april.csv"))).toEqual({
    name: "april.csv",
    status: "failed",
    reason: "unavailable",
  })
  expect((await readdir(project.documents)).sort()).toEqual(["april.csv", "may.csv"])
  expect(await readFile(path.join(project.documents, "april.csv"), "utf8")).toBe("april")
  expect(project.binned).toEqual([])
})

test("a replaced document that cannot be binned stays next to the new one", async () => {
  const project = await workspace()
  await addProjectDocuments(project.directory, [await project.source("may.csv", "may")], project.bin)

  expect(
    await replaceProjectDocument(
      { directory: project.directory, name: "may.csv" },
      await project.source("june.csv", "june"),
      project.refusing("may.csv"),
    ),
  ).toEqual({ name: "may.csv", status: "failed", reason: "unavailable" })
  expect((await readdir(project.documents)).sort()).toEqual(["june.csv", "may.csv"])
  expect(project.binned).toEqual([])
})

test("a document is found to be opened or removed", async () => {
  const project = await workspace()
  await addProjectDocuments(project.directory, [await project.source("a.txt", "a")], project.bin)
  const ref = { directory: project.directory, name: "a.txt" }

  expect(await projectDocument(ref)).toBe(path.join(project.documents, "a.txt"))
  await removeProjectDocument(ref, project.bin)
  expect(await readdir(project.documents)).toEqual([])
  expect(project.binned).toEqual(["a.txt"])
  await expect(removeProjectDocument(ref, project.bin)).rejects.toThrow()
})

test("looking for a document in a project without documents creates nothing", async () => {
  const project = await workspace()
  const ref = { directory: project.directory, name: "a.txt" }

  await expect(projectDocument(ref)).rejects.toThrow()
  await expect(removeProjectDocument(ref, project.bin)).rejects.toThrow()
  expect(await readdir(project.directory)).toEqual([])
})

test("a name cannot reach anything but a document", async () => {
  const project = await workspace()
  await addProjectDocuments(project.directory, [await project.source("a.txt", "a")], project.bin)
  await mkdir(path.join(project.documents, "Текст для агента"))
  await writeFile(path.join(project.documents, "Текст для агента", "a.txt"), "copy")
  await mkdir(path.join(project.documents, "folder"))
  await writeFile(path.join(project.documents, ".hidden"), "hidden")
  await writeFile(path.join(project.directory, "root.txt"), "root")
  const source = await project.source("new.txt", "new")

  for (const name of [
    "",
    "..",
    "../root.txt",
    "..\\root.txt",
    path.join(project.documents, "a.txt"),
    "Текст для агента/a.txt",
    "Текст для агента\\a.txt",
    "Текст для агента",
    "folder",
    ".hidden",
  ]) {
    const ref = { directory: project.directory, name }
    await expect(projectDocument(ref)).rejects.toThrow()
    await expect(removeProjectDocument(ref, project.bin)).rejects.toThrow()
    await expect(replaceProjectDocument(ref, source, project.bin)).rejects.toThrow()
  }

  expect(project.binned).toEqual([])
  expect((await readdir(project.documents)).sort()).toEqual([".hidden", "a.txt", "folder", "Текст для агента"])
})

test.skipIf(process.platform === "win32")("a document or its folder that is a link is not followed", async () => {
  const project = await workspace()
  const outside = await project.source("outside.txt", "outside")
  await mkdir(project.documents)
  await symlink(outside, path.join(project.documents, "link.txt"))
  const link = { directory: project.directory, name: "link.txt" }
  await expect(projectDocument(link)).rejects.toThrow()
  await expect(removeProjectDocument(link, project.bin)).rejects.toThrow()

  const other = await workspace()
  await symlink(path.dirname(outside), other.documents)
  const redirected = { directory: other.directory, name: "outside.txt" }
  await expect(projectDocument(redirected)).rejects.toThrow()
  await expect(removeProjectDocument(redirected, other.bin)).rejects.toThrow()
  expect([...project.binned, ...other.binned]).toEqual([])
})

test("only usual documents are opened, anything that could start a program is not", () => {
  const documents = ["a.docx", "ОТЧЁТ.PDF", "a.html", "a.json", "a.csv", "a.xlsx", "a.doc", "a.rtf", "a.ods", "a.JPG"]

  for (const name of documents) expect(opensAsDocument(name)).toBe(true)

  const others = ["a.exe", "a.bat", "a.cmd", "a.ps1", "a.js", "a.vbs", "a.lnk", "a.url", "a.sh", "a.desktop"]

  for (const name of [...others, "a.docm", "a.svg", "a.pdf.exe", "a.txt.", "txt", "a"]) expect(opensAsDocument(name)).toBe(false)
})

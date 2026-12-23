import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, lstat, mkdir, open, readdir, realpath, rename, rm } from "node:fs/promises"
import path from "node:path"
import { documentsFolder, documentTextFolder } from "@loginom-ai-agent/loginom-agent/project-documents"
import { instructionsBytes, instructionsMaxBytes } from "@loginom-ai-agent/loginom-host/settings-rpc"
import type { ProjectDocumentChange } from "./folders"

const instructions = "AGENTS.md"

// What the system opens in a viewer or an editor. Anything else may be a program.
const openable = new Set(
  [
    ["pdf", "doc", "docx", "rtf", "odt", "xls", "xlsx", "ods", "ppt", "pptx"],
    ["txt", "md", "csv", "tsv", "json", "yaml", "yml", "xml", "log", "html", "htm"],
    ["png", "jpg", "jpeg", "gif", "bmp", "webp", "tif", "tiff"],
  ]
    .flat()
    .map((extension) => `.${extension}`),
)

export function opensAsDocument(name: string) {
  return openable.has(path.extname(name).toLowerCase())
}

async function projectDirectory(directory: string) {
  const canonical = await realpath(directory)

  if (!path.isAbsolute(directory) || path.relative(canonical, directory)) throw new Error("Invalid project directory")

  return canonical
}

function isSource(name: string) {
  return !name.startsWith(".") && name.toLowerCase() !== instructions.toLowerCase()
}

export async function projectSources(directory: string) {
  const files = await readdir(await projectDirectory(directory), { withFileTypes: true })

  return files.filter((entry) => entry.isFile() && isSource(entry.name)).map((entry) => entry.name).sort()
}

export async function addProjectSource(directory: string, file: string) {
  const name = path.basename(file)

  if (!isSource(name)) throw new Error("Invalid project source name")

  await copyFile(file, path.join(await projectDirectory(directory), name), constants.COPYFILE_EXCL)
}

type Change = typeof ProjectDocumentChange.Type

/** Moves a file to the system's bin. */
type Bin = (file: string) => Promise<void>

// Windows and macOS see names that differ only in case or Unicode form as one file.
const nameKey = (name: string) => name.normalize().toLowerCase()

// A document is a file directly in the folder. `\` separates names on Windows only, so it is refused everywhere.
function isDocumentName(name: string) {
  return isSource(name) && !/[\\/]/.test(name) && nameKey(name) !== nameKey(documentTextFolder)
}

async function documentsDirectory(directory: string) {
  const folder = path.join(await projectDirectory(directory), documentsFolder)

  // A link would take the documents, and what is removed from them, somewhere else.
  if (!(await lstat(folder)).isDirectory()) throw new Error("Invalid project documents")

  return folder
}

async function sameFile(first: string, second: string) {
  const [a, b] = await Promise.all([lstat(first, { bigint: true }), lstat(second, { bigint: true })])

  // Some Windows drives report no file number.
  if (a.ino && a.dev === b.dev && a.ino === b.ino) return true

  return path.relative(await realpath(first), await realpath(second)) === ""
}

/** The path of an existing document. */
export async function projectDocument({ directory, name }: { directory: string; name: string }) {
  if (!isDocumentName(name)) throw new Error("Invalid project document name")

  const folder = await documentsDirectory(directory)
  const file = path.join(folder, name)

  // Only an exact entry of the folder: Windows would also resolve other spellings of a name.
  if (!(await readdir(folder)).includes(name) || !(await lstat(file)).isFile())
    throw new Error("Unknown project document")

  return file
}

// Copies a file among the documents, in place of its namesake and of `replaced`.
// Returns nothing when there is nothing to change.
async function putDocument(
  directory: string,
  file: string,
  bin: Bin,
  replaced?: string,
): Promise<Change | undefined> {
  const name = path.basename(file)
  const failed = (reason: "name" | "notFile" | "unavailable") => ({ name, status: "failed" as const, reason })

  if (!isDocumentName(name)) return failed("name")

  if (!path.isAbsolute(file)) return failed("unavailable")

  return (async () => {
    if (!(await lstat(file)).isFile()) return failed("notFile")

    await mkdir(path.join(await projectDirectory(directory), documentsFolder)).catch((error) => {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    })

    const folder = await documentsDirectory(directory)
    const names = await readdir(folder)
    const namesake = names.find((entry) => entry === name) ?? names.find((entry) => nameKey(entry) === nameKey(name))
    const old = namesake === undefined ? undefined : path.join(folder, namesake)

    if (old && !(await lstat(old)).isFile()) return failed("unavailable")

    // The picked file may be a document already: then there is nothing to copy.
    const present = old !== undefined && (await sameFile(file, old))

    if (present && (replaced === undefined || replaced === old)) return

    if (!present) {
      // A dot name is never a document, and stays short however long the file's name is.
      const pending = path.join(folder, `.${randomUUID()}`)

      try {
        await copyFile(file, pending, constants.COPYFILE_EXCL)

        // The namesake goes to the bin before its name is taken: without the bin nothing changes.
        if (old) await bin(old)
        await rename(pending, path.join(folder, name))
      } finally {
        await rm(pending, { force: true })
      }
    }

    // The replaced document goes last, when the new one is in place. If it cannot, both stay.
    if (replaced !== undefined && replaced !== old) {
      const kept = await bin(replaced).then(
        () => false,
        () => true,
      )

      if (kept) return { ...failed("unavailable"), name: path.basename(replaced) }
    }

    return { name, status: old ? ("replaced" as const) : ("added" as const) }
  })().catch(() => failed("unavailable"))
}

export async function addProjectDocuments(directory: string, files: readonly string[], bin: Bin) {
  const changes: Change[] = []

  // One after another: two of the files may have the same name.
  for (const file of files) {
    const change = await putDocument(directory, file, bin)

    if (change) changes.push(change)
  }

  return changes
}

export async function replaceProjectDocument(ref: { directory: string; name: string }, file: string, bin: Bin) {
  return (await putDocument(ref.directory, file, bin, await projectDocument(ref))) ?? null
}

export async function removeProjectDocument(ref: { directory: string; name: string }, bin: Bin) {
  await bin(await projectDocument(ref))
}

export async function readProjectInstructions(directory: string) {
  const file = path.join(await projectDirectory(directory), instructions)

  try {
    if (!(await lstat(file)).isFile()) throw new Error("Invalid project instructions")

    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))

    try {
      const buffer = Buffer.alloc(instructionsMaxBytes + 1)
      let size = 0

      while (size < buffer.byteLength) {
        const { bytesRead } = await handle.read(buffer, size, buffer.byteLength - size)

        if (!bytesRead) return buffer.toString("utf8", 0, size)

        size += bytesRead
      }

      throw new Error("Project instructions exceed the size limit")
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return ""

    throw error
  }
}

export async function saveProjectInstructions({ directory, text }: { directory: string; text: string }) {
  if (instructionsBytes(text) > instructionsMaxBytes) throw new Error("Project instructions exceed the size limit")

  const root = await projectDirectory(directory)
  const pending = path.join(root, `.${instructions}.${randomUUID()}`)
  const file = await open(pending, "wx")

  try {
    try {
      await file.writeFile(text)
    } finally {
      await file.close()
    }

    await rename(pending, path.join(root, instructions))
  } finally {
    await rm(pending, { force: true })
  }
}

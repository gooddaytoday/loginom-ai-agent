// A project's documents and their text copies. The copies on disk are the only state: the first line of each tells
// which state of the document it was made from.
import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { documentText, NoText } from "./project-document-text"
import { documentsFolder, documentTextFolder, type ProjectDocument } from "./project-documents-contract"

export type ListedDocument = ProjectDocument & {
  /** The document's own path, and the path of its text copy. */
  path: string
  copy: string
  /** The first heading or line of a ready copy. */
  about?: string
}

const header = /^<!-- loginom-document size=(\d+) mtime=([\d.]+)(?: reason=(\w+))? -->/

// System files and the lock files of Office are not the person's documents.
const isDocument = (name: string) =>
  !name.startsWith(".") && !name.startsWith("~$") && !["agents.md", "thumbs.db", "desktop.ini"].includes(name.toLowerCase())

function copyName(name: string) {
  if (Buffer.byteLength(name) <= 240) return `${name}.md`

  return `${[...name].slice(0, 60).join("")}-${createHash("sha256").update(name).digest("hex").slice(0, 8)}.md`
}

// A chat without a project has its own folder; folders made inside it do not make it a project.
function isLooseChat(directory: string) {
  const parts = directory.split(/[\\/]+/).filter(Boolean)

  return (
    parts.at(-3)?.toLowerCase() === "loginom ai agent" && parts.at(-2)?.toLowerCase() === "без проекта"
  )
}

const folder = (path: string) =>
  lstat(path).then(
    (info) => (info.isDirectory() ? ("folder" as const) : ("other" as const)),
    () => "absent" as const,
  )

// The first line and what follows it, without reading a large copy whole.
async function head(copy: string) {
  if (!(await lstat(copy).catch(() => undefined))?.isFile()) return
  const file = await open(copy, "r").catch(() => undefined)

  if (!file) return

  try {
    const buffer = Buffer.alloc(4096)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const [first, ...rest] = buffer.toString("utf8", 0, bytesRead).split("\n")
    const match = header.exec(first)

    if (!match) return

    return {
      size: Number(match[1]),
      mtime: Number(match[2]),
      reason: match[3] as Extract<ProjectDocument["text"], { status: "none" }>["reason"] | undefined,
      about: rest.map((line) => line.replace(/^#+\s*/, "").trim()).find(Boolean),
    }
  } finally {
    await file.close()
  }
}

/** `scratch` holds the temporary files of a conversion. */
export function projectDocuments(scratch: string) {
  const queues = new Map<string, Promise<void>>()
  const queued = new Set<string>()
  // Copies that could not be written, so that each list does not convert the document again.
  const unwritable = new Set<string>()
  const stop = new AbortController()

  async function prepare(texts: string, file: string, copy: string, key: string) {
    const info = await lstat(file)

    if (!info.isFile()) return

    const current = await head(copy)

    if (current && current.size === info.size && current.mtime === info.mtimeMs) return

    const made = await documentText(file, info.size, scratch, stop.signal).then(
      (text) => ({ reason: "", text }),
      (error) => {
        if (error instanceof NoText) return { reason: ` reason=${error.reason}`, text: "" }
        throw error
      },
    )
    const pending = join(texts, `.${randomUUID()}`)

    try {
      await mkdir(texts).catch(() => undefined)
      if ((await folder(texts)) !== "folder") throw new Error("Invalid document text folder")
      await writeFile(
        pending,
        `<!-- loginom-document size=${info.size} mtime=${info.mtimeMs}${made.reason} -->\n${made.text}`,
      )
      await rename(pending, copy)
    } catch {
      unwritable.add(key)
    } finally {
      await rm(pending, { force: true }).catch(() => undefined)
    }
  }

  // One document of a project at a time, and never the same state of a file twice.
  function enqueue(directory: string, key: string, run: () => Promise<void>) {
    if (queued.has(key) || unwritable.has(key) || stop.signal.aborted) return
    queued.add(key)
    queues.set(
      directory,
      (queues.get(directory) ?? Promise.resolve())
        .then(run)
        // The file could not be read now; a later list tries again.
        .catch(() => undefined)
        .finally(() => queued.delete(key)),
    )
  }

  return {
    /** Answers from what lies on disk, and starts the missing copies. */
    async list(directory: string): Promise<ListedDocument[]> {
      const documents = join(directory, documentsFolder)
      const texts = join(documents, documentTextFolder)

      if (isLooseChat(directory) || (await folder(documents)) !== "folder") return []

      // A Linux home may hold the person's own «Документы», which are not a project's.
      if ((await realpath(directory)) === (await realpath(homedir()).catch(() => ""))) return []

      const textState = await folder(texts)
      const names = (await readdir(documents, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && isDocument(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, "ru"))

      const list = await Promise.all(
        names.map(async (name): Promise<ListedDocument | undefined> => {
          const path = join(documents, name)
          const copy = join(texts, copyName(name))
          const info = await lstat(path).catch(() => undefined)

          if (!info) return

          const current = textState === "folder" ? await head(copy) : undefined
          const ready = current && current.size === info.size && current.mtime === info.mtimeMs
          const entry = { name, size: info.size, path, copy }

          if (ready && current.reason) return { ...entry, text: { status: "none", reason: current.reason } }
          if (ready) return { ...entry, text: { status: "ready" }, about: current.about }

          if (textState !== "other")
            enqueue(directory, `${copy}\0${info.size}\0${info.mtimeMs}`, () =>
              prepare(texts, path, copy, `${copy}\0${info.size}\0${info.mtimeMs}`),
            )

          return { ...entry, text: { status: "preparing" } }
        }),
      )

      if (textState === "folder") {
        const expected = new Set(names.map(copyName))

        // Only what was written here is removed.
        await Promise.all(
          (await readdir(texts))
            .filter((name) => name.endsWith(".md") && !expected.has(name))
            .map(async (name) => {
              if (await head(join(texts, name))) await rm(join(texts, name), { force: true }).catch(() => undefined)
            }),
        )
      }

      return list.filter((entry) => entry !== undefined)
    },
    close() {
      stop.abort()
    },
  }
}

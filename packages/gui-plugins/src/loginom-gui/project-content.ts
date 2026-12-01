import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, lstat, open, readdir, realpath, rename, rm } from "node:fs/promises"
import path from "node:path"
import { instructionsBytes, instructionsMaxBytes } from "@loginom-ai-agent/loginom-host/settings-rpc"

const instructions = "AGENTS.md"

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

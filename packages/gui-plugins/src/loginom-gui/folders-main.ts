import { mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import { conversationsFolder, workspaceFolder } from "./folders"

function folderName(title: string) {
  const clean = [...title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")]
    .slice(0, 60)
    .join("")
    .replace(/[. ]+$/, "")

  if (!clean) return "—"

  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(clean) ? `_${clean}` : clean
}

async function createFolder(parent: string, name: string) {
  await mkdir(parent, { recursive: true })
  const canonical = await realpath(parent)

  for (let index = 1; ; index++) {
    const suffix = index === 1 ? "" : ` (${index})`
    let remaining = 255 - Buffer.byteLength(suffix)
    let base = ""

    for (const point of name) {
      remaining -= Buffer.byteLength(point)

      if (remaining < 0) break

      base += point
    }

    const directory = path.join(canonical, base.replace(/[. ]+$/, "") + suffix)

    try {
      await mkdir(directory)

      return directory
    } catch (error) {
      if (!(error instanceof Error) || !hasCode(error, ["EEXIST"])) throw error
    }
  }
}

function hasCode(error: Error, codes: readonly string[]) {
  return "code" in error && codes.some((code) => code === error.code)
}

export function managedFolders(documents: string, profile: string, today = () => new Date()) {
  const drafts = path.join(profile, "drafts")

  const allocate = (folder: string, name: string) =>
    createFolder(path.join(documents, workspaceFolder, folder), name).catch((error) => {
      if (!(error instanceof Error) || !hasCode(error, ["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR", "ENOSPC"])) throw error

      return createFolder(path.join(profile, workspaceFolder, folder), name)
    })

  return {
    async draftDirectory(draftID: string) {
      if (!/^[a-z0-9-]{1,80}$/i.test(draftID)) throw new Error("Invalid draft ID")

      return createFolder(drafts, draftID)
    },
    async isDraftDirectory(directory: string) {
      const parent = await realpath(drafts).catch(() => undefined)

      return path.dirname(directory) === parent && /^[a-z0-9-]{1,80}(?: \(\d+\))?$/i.test(path.basename(directory))
    },
    project(title: string) {
      if (!title.trim()) throw new Error("Missing project name")

      return allocate("Проекты", folderName(title))
    },
    conversation(title: string) {
      const date = today()

      const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((part) => String(part).padStart(2, "0"))
        .join("-")

      return allocate(conversationsFolder, `${day} ${folderName(title)}`)
    },
  }
}

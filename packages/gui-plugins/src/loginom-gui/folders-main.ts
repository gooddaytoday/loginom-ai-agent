import { randomUUID } from "node:crypto"
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"
import { sameDirectory } from "@opencode/util/path"
import { documentsFolder } from "@loginom-ai-agent/loginom-agent/project-documents"
import {
  conversationsFolder,
  isManagedConversation,
  PendingProjectMove,
  projectsFolder,
  workspaceFolder,
  type MoveFilesResult,
} from "./folders"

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

async function absent(file: string) {
  return lstat(file).then(
    () => false,
    (error) => {
      if (error instanceof Error && hasCode(error, ["ENOENT"])) return true
      throw error
    },
  )
}

async function countFiles(directory: string): Promise<number> {
  let count = 0

  for (const item of await readdir(directory, { withFileTypes: true })) {
    count += item.isDirectory() ? await countFiles(path.join(directory, item.name)) : 1
  }

  return count
}

export function managedFolders(documents: string, profile: string, today = () => new Date(), moveEntry = rename) {
  const drafts = path.join(profile, "drafts")
  let sidebarChange: { token: string; unwatch?: () => void } | undefined
  const marker = (directory: string) => path.join(directory, ".loginom-move-pending")

  const allocate = (folder: string, name: string) =>
    createFolder(path.join(documents, workspaceFolder, folder), name).catch((error) => {
      if (!(error instanceof Error) || !hasCode(error, ["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR", "ENOSPC"]))
        throw error

      return createFolder(path.join(profile, workspaceFolder, folder), name)
    })

  async function directChild(directory: string, parent: string, canonicalParent: string) {
    const normalized = path.resolve(directory)

    if (!sameDirectory(path.dirname(normalized), parent)) throw new Error("Outside managed folders")

    const info = await lstat(normalized)
    const actual = await realpath(normalized)

    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      !sameDirectory(path.dirname(actual), canonicalParent) ||
      !sameDirectory(actual, path.join(canonicalParent, path.basename(normalized)))
    ) {
      throw new Error("Redirected managed folder")
    }

    return actual
  }

  async function managedChild(directory: string, folder: string) {
    const parent = path.dirname(path.resolve(directory))

    for (const base of [documents, profile]) {
      const configured = path.resolve(base, workspaceFolder, folder)
      const resolvedBase = await realpath(base).catch((cause: unknown) => {
        if (
          cause instanceof Error &&
          !sameDirectory(parent, configured) &&
          hasCode(cause, ["ENOENT", "ENOTDIR", "EACCES", "EPERM"])
        )
          return
        throw cause
      })

      if (!resolvedBase) continue
      const canonical = path.join(resolvedBase, workspaceFolder, folder)

      if (!sameDirectory(parent, configured) && !sameDirectory(parent, canonical)) continue

      return directChild(directory, parent, canonical)
    }

    throw new Error("Outside managed folders")
  }

  function conversationChild(directory: string) {
    if (!isManagedConversation(directory)) throw new Error("Expected a managed conversation folder")

    return managedChild(directory, conversationsFolder)
  }

  // Moving entries into an allocated directory works on Windows without replacing a directory
  // or renaming a session's open working directory.
  async function transfer(source: string, destination: string) {
    const moved: string[] = []

    try {
      for (const name of await readdir(source)) {
        const target = path.join(destination, name)

        if (!(await absent(target))) throw new Error("File already exists")
        await moveEntry(path.join(source, name), target)
        moved.push(name)
      }
    } catch (cause) {
      let restored = true

      for (const name of moved.reverse()) {
        const original = path.join(source, name)

        try {
          if (!(await absent(original))) throw new Error("File already exists")
          await moveEntry(path.join(destination, name), original)
        } catch {
          restored = false
        }
      }

      if (!restored) return "rollbackFailed"
      if (cause instanceof Error && hasCode(cause, ["EPERM", "EBUSY", "EACCES"])) return "busy"
      throw cause
    }

    return "moved"
  }

  const removeEmpty = (directory: string) =>
    rmdir(directory).catch((error) => {
      if (!(error instanceof Error) || !hasCode(error, ["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM", "EBUSY"])) throw error
    })

  function releaseSidebarChange(token: string) {
    if (sidebarChange?.token !== token) return

    const { unwatch } = sidebarChange
    sidebarChange = undefined
    unwatch?.()
  }

  return {
    async claimSidebarChange(watchOwner?: (release: () => void) => () => void) {
      if (sidebarChange) return null

      const claim: { token: string; unwatch?: () => void } = { token: randomUUID() }
      sidebarChange = claim
      claim.unwatch = watchOwner?.(() => releaseSidebarChange(claim.token))
      return claim.token
    },
    async releaseSidebarChange(token: string) {
      releaseSidebarChange(token)
    },
    async startProjectMove({ directory, move }: { directory: string; move: PendingProjectMove }) {
      // Unconfirmed transfers survive the window and the main process.
      await writeFile(marker(await managedChild(directory, projectsFolder)), JSON.stringify(move), { flag: "wx" })
    },
    async finishProjectMove(directory: string) {
      await unlink(marker(await managedChild(directory, projectsFolder)))
    },
    async projectMovePending(directory: string) {
      const file = marker(await managedChild(directory, projectsFolder))

      if (await absent(file)) return null
      if (!(await lstat(file)).isFile()) throw new Error("Invalid move marker")

      return Schema.decodeUnknownSync(Schema.fromJsonString(PendingProjectMove))(await readFile(file, "utf8"))
    },
    async countConversationFiles(directory: string) {
      return countFiles(await conversationChild(directory))
    },
    async validateProject(directory: string) {
      await managedChild(directory, projectsFolder)
    },
    async removeConversation(directory: string) {
      await rm(await conversationChild(directory), { recursive: true })
    },
    async removeProject(directory: string) {
      const project = await managedChild(directory, projectsFolder)

      if (!(await absent(marker(project)))) throw new Error("Unfinished conversation move")
      await rm(project, { recursive: true })
    },
    async moveFiles({
      source,
      project,
      title,
    }: {
      source: string
      project: string
      title: string
    }): Promise<MoveFilesResult> {
      const original = await conversationChild(source)
      const destination = await managedChild(project, projectsFolder)
      const count = await countFiles(original)
      const name = folderName(title)
      // A conversation's folder must not become the project's documents, whatever the case of its title.
      const reserved = name.normalize().toLowerCase() === documentsFolder.toLowerCase()
      const directory = await createFolder(destination, reserved ? `_${name}` : name)

      try {
        const type = await transfer(original, directory)

        if (type === "moved") return { type, directory, count }
        await removeEmpty(directory)

        return { type }
      } catch (cause) {
        await removeEmpty(directory)
        throw cause
      }
    },
    async finishMove({
      source,
      project,
      directory,
      keep,
    }: {
      source: string
      project: string
      directory: string
      keep: boolean
    }) {
      const original = await conversationChild(source)
      const destination = await managedChild(project, projectsFolder)
      const staged = await directChild(directory, destination, destination)

      if (keep) {
        await removeEmpty(original)
      } else {
        if ((await transfer(staged, original)) !== "moved") throw new Error("Could not restore conversation files")
        await removeEmpty(staged)
      }
    },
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

      return allocate(projectsFolder, folderName(title))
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

import {
  isInvalidRequestError,
  isSessionNotFoundError,
  type OpenCodeClient,
  type SessionInfo,
  type SessionsResponse,
} from "@opencode/client/promise"
import { sameDirectory } from "@opencode/util/path"
import type { managedFolders } from "./folders-main"
import { isManagedConversation, isManagedProject } from "./folders"
import type { SidebarAction, SidebarActionIssue } from "./machine"

type TargetProject = { directory: string; title: string }

type SidebarOperationsInput = {
  session: Pick<OpenCodeClient["session"], "get" | "list" | "active" | "move" | "remove" | "update">
  folders: Pick<
    ReturnType<typeof managedFolders>,
    | "countConversationFiles"
    | "moveFiles"
    | "finishMove"
    | "validateProject"
    | "removeProject"
    | "removeConversation"
    | "conversation"
  >
  project(id: string): TargetProject | undefined
  hidden(session: SessionInfo): boolean
  busy(session: SessionInfo): boolean
  createProject(name: string): Promise<TargetProject>
  registerLoose(directory: string): Promise<void>
  forgetLoose(directory: string): Promise<boolean>
  observe?(session: SessionInfo): void
  sessionDeleted(id: string, directory: string): void
  projectDeleted(id: string, directory: string): Promise<void>
}

export class SidebarActionError extends Error {
  constructor(
    readonly issue: SidebarActionIssue,
    options?: ErrorOptions,
  ) {
    super(issue, options)
  }
}

export function createSidebarOperations(input: SidebarOperationsInput) {
  const { session, folders } = input
  const privateFolder = (item: SessionInfo) => input.hidden(item) && isManagedConversation(item.location.directory)

  function project(id: string) {
    const selected = input.project(id)

    if (!selected || !isManagedProject(selected.directory)) throw new SidebarActionError("actionUnavailable")

    return selected
  }

  function requireIdle(item: SessionInfo) {
    if (input.busy(item) || (item.time.busy ?? 0) > (item.time.idle ?? 0)) throw new SidebarActionError("actionBusy")
  }

  async function removeSession(item: SessionInfo) {
    try {
      await session.remove({ sessionID: item.id })
    } catch (cause) {
      if (!isSessionNotFoundError(cause)) throw cause
    }

    input.sessionDeleted(item.id, item.location.directory)
  }

  async function removeProject(id: string) {
    const selected = project(id)
    await folders.validateProject(selected.directory)

    const inventory: SessionInfo[] = []
    let cursor: NonNullable<SessionsResponse["cursor"]["next"]> | undefined

    do {
      const page = await session.list({ project: id, limit: 100, cursor })
      inventory.push(...page.data)
      cursor = page.cursor.next ?? undefined
    } while (cursor)

    // Check every page, including archived sessions and children, before deleting any of them.
    const active = await session.active()

    for (const item of inventory) {
      if (active[item.id]) throw new SidebarActionError("actionBusy")
      requireIdle(item)
    }

    const ids = new Set(inventory.map((item) => item.id))

    for (const item of inventory) {
      if (item.parentID && ids.has(item.parentID)) continue
      const current = await session.get({ sessionID: item.id }).catch((cause: unknown) => {
        if (!isSessionNotFoundError(cause)) throw cause
      })

      if (!current || current.projectID !== id) continue
      requireIdle(current)
      await removeSession(item)
    }

    const remaining = await session.list({ project: id, limit: 1 })

    if (remaining.data.length) throw new SidebarActionError("actionBusy")

    for (const item of inventory) {
      if (item.parentID && ids.has(item.parentID)) input.sessionDeleted(item.id, item.location.directory)
    }

    await folders.removeProject(selected.directory)
    await input.projectDeleted(id, selected.directory)
  }

  async function move(item: SessionInfo, target: Extract<SidebarAction, { type: "move" }>["target"]) {
    requireIdle(item)
    const source = item.location.directory

    if (target.type === "loose") {
      if (input.hidden(item)) throw new SidebarActionError("actionUnavailable")
      const directory = await folders.conversation(item.title ?? item.id)

      let keep = false
      let sent = false

      try {
        await input.registerLoose(directory)
        const current = await session.get({ sessionID: item.id })

        if (!sameDirectory(current.location.directory, source)) throw new SidebarActionError("actionUnavailable")
        requireIdle(current)
        sent = true
        await session.move({ sessionID: item.id, directory })
        keep = true
      } catch (cause) {
        if (sent && !rejectedMove(cause)) keep = true
        throw cause
      } finally {
        if (!keep) await input.forgetLoose(directory)
      }

      return { type: "detached" as const }
    }

    const selected = target.type === "new" ? await input.createProject(target.name) : project(target.id)

    if (sameDirectory(source, selected.directory)) throw new SidebarActionError("actionUnavailable")
    await folders.validateProject(selected.directory)
    const current = await session.get({ sessionID: item.id })

    if (
      !sameDirectory(current.location.directory, source) ||
      current.projectID === (target.type === "project" ? target.id : undefined)
    )
      throw new SidebarActionError("actionUnavailable")
    requireIdle(current)

    const staged = privateFolder(current)
      ? await folders.moveFiles({ source, project: selected.directory, title: item.title ?? item.id })
      : undefined

    if (staged && staged.type !== "moved")
      throw new SidebarActionError(staged.type === "busy" ? "actionFilesBusy" : "actionFilesRestoreFailed")

    const finish = (keep: boolean) =>
      staged &&
      folders.finishMove({
        source,
        project: selected.directory,
        directory: staged.directory,
        keep,
      })

    try {
      requireIdle(current)
      await session.move({ sessionID: item.id, directory: selected.directory })
    } catch (cause) {
      if (staged && !rejectedMove(cause) && !(cause instanceof SidebarActionError))
        throw new SidebarActionError("actionMoveUncertain", { cause })

      try {
        await finish(false)
      } catch (rollback) {
        throw new SidebarActionError("actionFilesRestoreFailed", { cause: rollback })
      }

      throw cause
    }

    await finish(true)
    return { type: "moved" as const, project: selected, count: staged?.count ?? 0 }
  }

  return {
    async count(id: string) {
      const item = await session.get({ sessionID: id })

      if (privateFolder(item)) return folders.countConversationFiles(item.location.directory)
    },
    async execute(action: SidebarAction) {
      if (action.type === "deleteProject") return removeProject(action.id)

      const item = await session.get({ sessionID: action.id })
      input.observe?.(item)

      if (action.type === "rename") {
        await session.update({ sessionID: item.id, title: action.title })
        return
      }

      if (action.type === "move") return move(item, action.target)
      await removeSession(item)

      if (action.files && privateFolder(item)) await folders.removeConversation(item.location.directory)
    },
  }
}

function rejectedMove(cause: unknown) {
  return isInvalidRequestError(cause) || isSessionNotFoundError(cause)
}

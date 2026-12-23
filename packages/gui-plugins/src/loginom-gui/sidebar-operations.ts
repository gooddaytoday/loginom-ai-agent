import {
  isInvalidRequestError,
  isSessionNotFoundError,
  type OpenCodeClient,
  type SessionInfo,
  type SessionsResponse,
} from "@opencode/client/promise"
import { sameDirectory } from "@opencode/util/path"
import type { ShellNavigationInput } from "@opencode/plugin/gui/builtin"
import type { managedFolders } from "./folders-main"
import { isManagedConversation, isManagedProject } from "./folders"
import type { ProjectContent, SidebarAction, SidebarActionIssue } from "./machine"

type TargetProject = { directory: string; title: string }

type SidebarOperationsInput = {
  session: Pick<OpenCodeClient["session"], "get" | "list" | "active" | "move" | "update">
  folders: Pick<
    ReturnType<typeof managedFolders>,
    | "countConversationFiles"
    | "moveFiles"
    | "finishMove"
    | "validateProject"
    | "removeProject"
    | "removeConversation"
    | "conversation"
    | "releaseSidebarChange"
    | "startProjectMove"
    | "finishProjectMove"
    | "projectMovePending"
  > & { claimSidebarChange(): Promise<string | null> }
  project(id: string): TargetProject | undefined
  hidden(session: SessionInfo): boolean
  busy(session: SessionInfo): boolean
  createProject(name: string): Promise<TargetProject>
  registerLoose(directory: string): Promise<void>
  forgetLoose(directory: string): Promise<boolean>
  forgetNewProject(directory: string): Promise<boolean>
  observe?(session: SessionInfo): void
  removeSessions: NonNullable<ShellNavigationInput["removeSessions"]>
  sessionDeleted(id: string, directory: string): void
  projectDeleted(id: string, directory: string): Promise<void>
  renameProject(id: string, name: string): Promise<void>
  /** Gives a new project what was typed with its name. Tells about failures itself. */
  fillProject(directory: string, content: Partial<ProjectContent>): Promise<void>
}

export class SidebarActionError extends Error {
  constructor(
    readonly issue: SidebarActionIssue,
    options?: ErrorOptions,
  ) {
    super(typeof issue === "string" ? issue : issue.reason, options)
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

  async function listAll(filter: NonNullable<Parameters<typeof session.list>[0]>) {
    const items: SessionInfo[] = []
    let cursor: NonNullable<SessionsResponse["cursor"]["next"]> | undefined

    do {
      const page = await session.list({ ...filter, limit: 100, cursor })
      items.push(...page.data)
      cursor = page.cursor.next ?? undefined
    } while (cursor)

    return items
  }

  async function validateCascade(inventory: readonly SessionInfo[], projectID: string, check: { idle: boolean }) {
    // The server follows parentID across projects, including archived descendants.
    const seen = new Map<string, SessionInfo>()
    const pending = [...inventory]

    for (const item of pending) {
      if (seen.has(item.id)) continue
      seen.set(item.id, item)

      if (item.projectID !== projectID) throw new SidebarActionError("actionCrossProject")

      pending.push(...(await listAll({ parentID: item.id })))
    }

    if (check.idle) {
      const active = await session.active()

      for (const item of seen.values()) {
        if (active[item.id]) throw new SidebarActionError("actionBusy")
        requireIdle(item)
      }
    }

    return seen
  }

  async function requireNoPendingMove(directory: string) {
    const pending = await folders.projectMovePending(directory)

    if (!pending) return
    const location = await session.get({ sessionID: pending.sessionID }, { signal: AbortSignal.timeout(5_000) }).then(
      (item) => item.location.directory,
      () => undefined,
    )

    if (!location || !sameDirectory(location, pending.destination))
      throw new SidebarActionError("actionProjectMovePending")

    await folders.finishProjectMove(directory)
  }

  async function removeProject(id: string) {
    const selected = project(id)
    await folders.validateProject(selected.directory)

    await requireNoPendingMove(selected.directory)

    const inventory = await listAll({ project: id })
    await validateCascade(inventory, id, { idle: true })

    const ids = new Set(inventory.map((item) => item.id))
    const roots: string[] = []

    for (const item of inventory) {
      if (item.parentID && ids.has(item.parentID)) continue
      const current = await session.get({ sessionID: item.id }).catch((cause: unknown) => {
        if (!isSessionNotFoundError(cause)) throw cause
      })

      if (!current || current.projectID !== id) continue

      await validateCascade([current], id, { idle: true })
      roots.push(current.id)
    }

    let deleted = 0

    async function removeRoots() {
      let checked = new Map<string, SessionInfo>()

      return input.removeSessions(roots, {
        async beforeRemove(sessionID) {
          const current = await session.get({ sessionID })

          if (current.projectID !== id) throw new SidebarActionError("actionUnavailable")

          checked = await validateCascade([current], id, { idle: true })
        },
        onRemoved() {
          deleted += checked.size
          for (const item of checked.values()) input.sessionDeleted(item.id, item.location.directory)
        },
      })
    }

    try {
      if (roots.length && !(await removeRoots())) {
        if (!deleted) return
        throw new SidebarActionError("actionFailed")
      }

      const remaining = await session.list({ project: id, limit: 1 })

      if (remaining.data.length) throw new SidebarActionError("actionBusy")

      await folders.removeProject(selected.directory)
      await input.projectDeleted(id, selected.directory)
    } catch (cause) {
      if (!deleted) throw cause

      const issue = cause instanceof SidebarActionError ? cause.issue : "actionFailed"
      const remaining = await listAll({ project: id }).then(
        (items) => items.length,
        () => undefined,
      )
      throw new SidebarActionError(
        {
          type: "projectPartial",
          reason: typeof issue === "string" ? issue : issue.reason,
          removed: deleted,
          remaining,
        },
        { cause },
      )
    }
  }

  async function sendMove(id: string, directory: string) {
    try {
      await session.move({ sessionID: id, directory }, { signal: AbortSignal.timeout(10_000) })
    } catch (cause) {
      if (rejectedMove(cause)) throw cause
      // The reply can be lost after the server enqueues the move.
      throw new SidebarActionError("actionMoveUncertain", { cause })
    }

    const signal = AbortSignal.timeout(10_000)

    try {
      while (!signal.aborted) {
        const current = await session.get({ sessionID: id }, { signal })

        if (sameDirectory(current.location.directory, directory)) {
          input.observe?.(current)
          return
        }

        await new Promise<void>((resolve) => setTimeout(resolve, 100))
      }
    } catch (cause) {
      throw new SidebarActionError("actionMoveUncertain", { cause })
    }

    throw new SidebarActionError("actionMoveUncertain")
  }

  async function currentForMove(item: SessionInfo) {
    const current = await session.get({ sessionID: item.id })

    if (!sameDirectory(current.location.directory, item.location.directory) || current.projectID !== item.projectID)
      throw new SidebarActionError("actionUnavailable")
    requireIdle(current)

    return current
  }

  async function move(item: SessionInfo, target: Extract<SidebarAction, { type: "move" }>["target"]) {
    requireIdle(item)
    const source = item.location.directory
    const sourceDirectory = input.project(item.projectID)?.directory ?? source
    const sourceProject = isManagedProject(sourceDirectory) ? sourceDirectory : undefined
    const markers: string[] = []
    let keepMarkers = false
    let created: TargetProject | undefined
    let completed = false

    async function mark(directory: string, destination: string) {
      await requireNoPendingMove(directory)
      await folders.startProjectMove({ directory, move: { sessionID: item.id, destination } })
      markers.push(directory)
    }

    try {
      // Re-read and validate the session before allocating anything for a new project.
      const current = await currentForMove(item)

      if (sourceProject) await requireNoPendingMove(sourceProject)

      if (target.type === "loose") {
        if (input.hidden(current)) throw new SidebarActionError("actionUnavailable")
        const directory = await folders.conversation(item.title ?? item.id)

        try {
          if (sourceProject) await mark(sourceProject, directory)
          await input.registerLoose(directory)
          await currentForMove(item)
          await sendMove(item.id, directory)
        } catch (cause) {
          keepMarkers = cause instanceof SidebarActionError && cause.issue === "actionMoveUncertain"
          if (!keepMarkers) await input.forgetLoose(directory).catch(() => undefined)
          throw cause
        }

        return { type: "detached" as const }
      }

      if (target.type === "project" && current.projectID === target.id)
        throw new SidebarActionError("actionUnavailable")

      const selected = target.type === "new" ? (created = await input.createProject(target.name)) : project(target.id)

      if (sameDirectory(source, selected.directory)) throw new SidebarActionError("actionUnavailable")
      await folders.validateProject(selected.directory)
      if (sourceProject) await mark(sourceProject, selected.directory)
      await mark(selected.directory, selected.directory)

      const latest = await currentForMove(item)
      const staged = privateFolder(latest)
        ? await folders.moveFiles({ source, project: selected.directory, title: item.title ?? item.id })
        : undefined

      if (staged?.type === "busy") throw new SidebarActionError("actionFilesBusy")
      if (staged?.type === "rollbackFailed") {
        keepMarkers = true
        throw new SidebarActionError("actionFilesRestoreFailed")
      }

      const finish = (keep: boolean) =>
        staged?.type === "moved" &&
        folders.finishMove({ source, project: selected.directory, directory: staged.directory, keep })

      try {
        requireIdle(latest)
        await sendMove(item.id, selected.directory)
      } catch (cause) {
        keepMarkers = cause instanceof SidebarActionError && cause.issue === "actionMoveUncertain"
        if (keepMarkers) throw cause

        try {
          await finish(false)
        } catch (rollback) {
          keepMarkers = true
          throw new SidebarActionError("actionFilesRestoreFailed", { cause: rollback })
        }

        throw cause
      }

      completed = true
      await finish(true)
      if (target.type === "new") await input.fillProject(selected.directory, target)

      return { type: "moved" as const, project: selected, count: staged?.type === "moved" ? staged.count : 0 }
    } finally {
      if (!keepMarkers) {
        for (const directory of markers) await folders.finishProjectMove(directory)
        if (created && !completed) await input.forgetNewProject(created.directory).catch(() => undefined)
      }
    }
  }

  async function change<T>(run: () => Promise<T>) {
    const token = await folders.claimSidebarChange()

    if (!token) throw new SidebarActionError("actionBusy")

    try {
      return await run()
    } finally {
      await folders.releaseSidebarChange(token)
    }
  }

  return {
    async count(id: string) {
      const item = await session.get({ sessionID: id })

      if (privateFolder(item)) return folders.countConversationFiles(item.location.directory)
    },
    async execute(action: SidebarAction) {
      if (action.type === "rename") {
        const item = await session.get({ sessionID: action.id })
        input.observe?.(item)
        await session.update({ sessionID: item.id, title: action.title })
        return
      }

      // Only the name the app shows changes: the folder on the disk keeps its own.
      if (action.type === "renameProject") return input.renameProject(action.id, action.title)

      return change(async () => {
        if (action.type === "deleteProject") return removeProject(action.id)

        const item = await session.get({ sessionID: action.id })
        input.observe?.(item)

        if (action.type === "move") return move(item, action.target)

        await validateCascade([item], item.projectID, { idle: false })

        const removed = await input.removeSessions([item.id], {
          onRemoved: () => input.sessionDeleted(item.id, item.location.directory),
        })

        if (!removed) return

        if (action.files && privateFolder(item)) await folders.removeConversation(item.location.directory)
      })
    },
  }
}

function rejectedMove(cause: unknown) {
  return isInvalidRequestError(cause) || isSessionNotFoundError(cause)
}

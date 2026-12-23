import { pathKey } from "@/workspaces/path-key"

// What the Loginom product's message field shows only when there is a reason to.

type Model = { id: string; providerID: string }

/** The model leaves the «+» menu for the field while there is none to use or the chosen one did not answer. */
export function modelTrouble(input: {
  loading: boolean
  /** A usage limit holds the chosen model back. */
  limited: boolean
  current: Model | undefined
  messages: readonly { type: string; model?: Model; error?: { type: string } }[]
}) {
  if (input.loading) return false

  if (!input.current || input.limited) return true
  const last = input.messages.findLast((message) => message.type === "assistant" || message.type === "user")

  // A declined request is an answer, so it is no reason to change the model.
  if (!last?.error?.type.startsWith("provider.") || last.error.type === "provider.content-filter") return false

  return last.model?.id === input.current.id && last.model.providerID === input.current.providerID
}

/**
 * Whether the conversation is in a project the person created. Folders of conversations without a project are hidden
 * from the project list; the home folder and the default project appear in it without anyone creating them.
 */
export function inOwnProject(
  directory: string,
  projects: readonly { id: string; worktree: string; sandboxes?: readonly string[] }[],
  home: string,
) {
  const key = pathKey(directory)

  return projects.some(
    (project) =>
      // The shared `global` ID is the default project, as the workspace picker treats it.
      project.id !== "global" &&
      pathKey(project.worktree) !== pathKey(home) &&
      [project.worktree, ...(project.sandboxes ?? [])].some((path) => pathKey(path) === key),
  )
}

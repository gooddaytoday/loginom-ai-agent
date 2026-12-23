// What the window remembers about projects between the openings of their page. Kept until the app closes.
import type { IpcClient } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { ManagedFolders, ProjectDocumentChange } from "./folders"
import type { ProjectContent } from "./machine"

const drafts = new Map<string, string>()

/** The text a person typed into a project's instructions and did not save. */
export const instructionsDraft = (directory: string) => ({
  read: () => drafts.get(directory),
  write(text: string | undefined) {
    if (text === undefined) drafts.delete(directory)
    else drafts.set(directory, text)
  },
})

type Change = typeof ProjectDocumentChange.Type

const [results, setResults] = createSignal<ReadonlyMap<string, readonly Change[]>>(new Map())

/** What the last addition to a project's documents did. */
export const documentResults = (directory: string) => results().get(directory)

export function reportDocuments(directory: string, changes: readonly Change[] | undefined) {
  setResults((current) => {
    const next = new Map(current)

    if (changes) next.set(directory, changes)
    else next.delete(directory)

    return next
  })
}

/**
 * Gives a new project what was typed with its name. Never fails: unsaved instructions stay as the window's draft, and a
 * document that was not added is reported. `documents` settles after the answer, as copying can take long.
 */
export async function fillProject(
  folders: IpcClient<(typeof ManagedFolders)["spec"]>,
  directory: string,
  content: Partial<ProjectContent>,
) {
  const text = content.instructions?.trim()
  const files = content.files ?? []

  const instructionsFailed = text
    ? await folders.saveProjectInstructions({ directory, text }).then(
        () => false,
        () => {
          instructionsDraft(directory).write(text)

          return true
        },
      )
    : false

  const documents = files.length
    ? folders
        .addProjectDocuments({ directory, files })
        .catch(() =>
          files.map((file) => ({
            name: file.split(/[\\/]/).at(-1) ?? file,
            status: "failed" as const,
            reason: "unavailable" as const,
          })),
        )
        .then((changes) => {
          reportDocuments(directory, changes)

          return changes.filter((change) => change.status === "failed").map((change) => change.name)
        })
    : Promise.resolve([])

  return { instructionsFailed, documents }
}

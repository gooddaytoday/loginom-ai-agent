import type { IpcClient } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { ManagedFolders, ProjectDocumentChange } from "./folders"
import type { ProjectContent } from "./machine"

type Change = typeof ProjectDocumentChange.Type

export type ProjectMemory = ReturnType<typeof createProjectMemory>

/** What the window remembers about projects between the openings of their page. Kept until the app closes. */
export function createProjectMemory() {
  const drafts = new Map<string, string>()
  const [results, setResults] = createSignal<ReadonlyMap<string, readonly Change[]>>(new Map())

  return {
    /** The text a person typed into a project's instructions and did not save. */
    instructionsDraft: (directory: string) => ({
      read: () => drafts.get(directory),
      write(text: string | undefined) {
        if (text === undefined) drafts.delete(directory)
        else drafts.set(directory, text)
      },
    }),
    /** What the last addition to a project's documents did. */
    documentResults: (directory: string) => results().get(directory),
    reportDocuments(directory: string, changes: readonly Change[] | undefined) {
      setResults((current) => {
        const next = new Map(current)

        if (changes) next.set(directory, changes)
        else next.delete(directory)

        return next
      })
    },
  }
}

/**
 * Gives a new project what was typed with its name. Never fails: unsaved instructions stay as the window's draft, and a
 * document that was not added is reported. `documents` settles after the answer, as copying can take long.
 */
export async function fillProject(
  memory: ProjectMemory,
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
          memory.instructionsDraft(directory).write(text)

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
          memory.reportDocuments(directory, changes)

          return changes.filter((change) => change.status === "failed").map((change) => change.name)
        })
    : Promise.resolve([])

  return { instructionsFailed, documents }
}

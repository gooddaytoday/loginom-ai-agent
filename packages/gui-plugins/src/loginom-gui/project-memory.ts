// What the window remembers about projects between the openings of their page. Kept until the app closes.
import { createSignal } from "solid-js"
import type { ProjectDocumentChange } from "./folders"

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

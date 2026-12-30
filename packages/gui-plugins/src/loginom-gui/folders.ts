import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

export const workspaceFolder = "Loginom AI Agent"

export const conversationsFolder = "Без проекта"

export const projectsFolder = "Проекты"

const moveFilesInput = Schema.Struct({ source: Schema.String, project: Schema.String, title: Schema.String })
const finishMoveInput = Schema.Struct({
  source: Schema.String,
  project: Schema.String,
  directory: Schema.String,
  keep: Schema.Boolean,
})

function managedFolderName(directory: string, folder: string) {
  const parts = directory.split(/[\\/]+/).filter(Boolean)
  const windows = /^[a-z]:[/\\]/i.test(directory) || directory.startsWith("//") || directory.startsWith("\\\\")
  const normalize = (part: string | undefined) => (windows ? part?.toLowerCase() : part)

  if (normalize(parts.at(-3)) !== normalize(workspaceFolder) || normalize(parts.at(-2)) !== normalize(folder)) return

  return parts.at(-1)
}

export function isManagedProject(directory: string) {
  return managedFolderName(directory, projectsFolder) !== undefined
}

export function isManagedConversation(directory: string) {
  return /^\d{4}-\d{2}-\d{2} .+/.test(managedFolderName(directory, conversationsFolder) ?? "")
}

const MoveFilesResult = Schema.Union([
  Schema.Struct({ type: Schema.Literal("moved"), directory: Schema.String, count: Schema.Number }),
  Schema.Struct({ type: Schema.Literals(["busy", "rollbackFailed"]) }),
])
export type MoveFilesResult = typeof MoveFilesResult.Type

const ProjectDocumentRef = Schema.Struct({ directory: Schema.String, name: Schema.String })

export const ProjectDocumentChange = Schema.Union([
  Schema.Struct({ name: Schema.String, status: Schema.Literals(["added", "replaced"]) }),
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("failed"),
    reason: Schema.Literals(["name", "notFile", "unavailable"]),
  }),
])

export const PendingProjectMove = Schema.Struct({ sessionID: Schema.String, destination: Schema.String })
export type PendingProjectMove = typeof PendingProjectMove.Type

export const ManagedFolders = Ipc.define({
  id: "loginom-gui.folders",
  methods: {
    draftDirectory: { input: Schema.String, output: Schema.String },
    isDraftDirectory: { input: Schema.String, output: Schema.Boolean },
    project: { input: Schema.String, output: Schema.String },
    conversation: { input: Schema.String, output: Schema.String },
    projectSources: { input: Schema.String, output: Schema.Array(Schema.String) },
    // `files` are paths of dropped files; without them the system picker opens. A cancelled picker adds nothing.
    addProjectDocuments: {
      input: Schema.Struct({ directory: Schema.String, files: Schema.optional(Schema.Array(Schema.String)) }),
      output: Schema.Array(ProjectDocumentChange),
    },
    // Picks one file to take the document's place. The new file keeps its own name. Null: nothing changed.
    replaceProjectDocument: { input: ProjectDocumentRef, output: Schema.NullOr(ProjectDocumentChange) },
    openProjectDocument: { input: ProjectDocumentRef, output: Schema.Void },
    removeProjectDocument: { input: ProjectDocumentRef, output: Schema.Void },
    readProjectInstructions: { input: Schema.String, output: Schema.String },
    saveProjectInstructions: {
      input: Schema.Struct({ directory: Schema.String, text: Schema.String }),
      output: Schema.Void,
    },
    claimSidebarChange: { output: Schema.NullOr(Schema.String) },
    releaseSidebarChange: { input: Schema.String, output: Schema.Void },
    startProjectMove: {
      input: Schema.Struct({ directory: Schema.String, move: PendingProjectMove }),
      output: Schema.Void,
    },
    finishProjectMove: { input: Schema.String, output: Schema.Void },
    projectMovePending: { input: Schema.String, output: Schema.NullOr(PendingProjectMove) },
    countConversationFiles: { input: Schema.String, output: Schema.Number },
    validateProject: { input: Schema.String, output: Schema.Void },
    removeConversation: { input: Schema.String, output: Schema.Void },
    removeProject: { input: Schema.String, output: Schema.Void },
    moveFiles: {
      input: moveFilesInput,
      output: MoveFilesResult,
    },
    finishMove: { input: finishMoveInput, output: Schema.Void },
  },
})

export async function allocateManagedFolder(
  pending: Promise<string>,
  use: (directory: string) => Promise<void>,
  forget: (directory: string) => Promise<boolean>,
) {
  const directory = await pending

  const finish = async (keep: boolean) => {
    if (!keep) await forget(directory)
  }

  try {
    await use(directory)

    return { directory, finish }
  } catch (error) {
    await finish(false).catch(() => undefined)
    throw error
  }
}

export function conversationTitle(prompt: string, fallback: string) {
  const line = prompt.trim().split(/\r?\n/, 1)[0] ?? ""

  return [...(line.replace(/\s+/g, " ") || fallback)].slice(0, 60).join("").trimEnd()
}

/** A name for a file or a folder that Windows, macOS and Linux all accept, without an extension. */
export function safeName(title: string) {
  const clean = [...title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")]
    .slice(0, 60)
    .join("")
    .replace(/[. ]+$/, "")

  if (!clean) return "—"

  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(clean) ? `_${clean}` : clean
}

export function availableProjectName(requested: string, existing: readonly string[]) {
  const names = new Set(existing.map((name) => name.normalize().toLowerCase()))
  let name = requested

  for (let index = 2; names.has(name.normalize().toLowerCase()); index++) name = `${requested} (${index})`

  return name
}

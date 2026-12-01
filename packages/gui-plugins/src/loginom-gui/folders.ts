import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

export const workspaceFolder = "Loginom AI Agent"

export const conversationsFolder = "Без проекта"

export const ManagedFolders = Ipc.define({
  id: "loginom-gui.folders",
  methods: {
    draftDirectory: { input: Schema.String, output: Schema.String },
    isDraftDirectory: { input: Schema.String, output: Schema.Boolean },
    project: { input: Schema.String, output: Schema.String },
    conversation: { input: Schema.String, output: Schema.String },
    projectSources: { input: Schema.String, output: Schema.Array(Schema.String) },
    addProjectSource: { input: Schema.String, output: Schema.Void },
    readProjectInstructions: { input: Schema.String, output: Schema.String },
    saveProjectInstructions: {
      input: Schema.Struct({ directory: Schema.String, text: Schema.String }),
      output: Schema.Void,
    },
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

export function availableProjectName(requested: string, existing: readonly string[]) {
  const names = new Set(existing.map((name) => name.normalize().toLowerCase()))
  let name = requested

  for (let index = 2; names.has(name.normalize().toLowerCase()); index++) name = `${requested} (${index})`

  return name
}

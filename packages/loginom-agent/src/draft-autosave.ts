// A step can lock the scenario, and a long build that was never saved is lost with it. So the product keeps a draft itself,
// between two steps: the runtime binds the references the model holds to the saved file, the scenario stays open and
// calculated, and the model, which tends to end the turn with a saved draft as its result, has nothing to decide.
import { randomUUID } from "node:crypto"
import type { DockReply } from "@loginom-ai-agent/loginom-host/loginom-result"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { isRecord } from "@opencode/util/record"
import { isFallbackTitle } from "@opencode/util/session-title-fallback"

const firstNodes = 3
const nextNodes = 6
const mostNames = 5
const mostRefusals = 3
const draftName = / черновик(?: \d+)?\.lgp$/u

type Draft = {
  document: unknown
  folder: string
  /** The file the open package is saved in. Without one it is still an unsaved draft. */
  path?: string
  /** The nodes changed since the last save. */
  nodes: Set<string>
  refusals: number
  /** Not ours to save: an original, the person's own file, or a save that nobody could confirm. */
  off: boolean
}
type Send = (name: string, args: Record<string, unknown>) => Promise<typeof DockReply.Type>

const receipt = (reply: typeof DockReply.Type): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(String(reply.content[0]?.text))
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}
const record = (value: unknown) => (isRecord(value) ? value : {})
const text = (value: unknown) => (typeof value === "string" ? value : undefined)

function draftPath(folder: string, title: string | undefined, index: number) {
  const name = (isFallbackTitle(title) ? "" : title!).replace(/[^\p{L}\p{N}_()№-]+/gu, " ").trim().slice(0, 60).trim().replace(/ ?черновик$/iu, "")
  return `${folder}/${name || "Сценарий"} черновик${index ? ` ${index + 1}` : ""}.lgp`
}

const note = (path: string) =>
  `Черновик сохранён автоматически: ${path}. Это не итог и не конец работы: document_id, workflow_id и node_id прежние, продолжай со следующего шага. ` +
  "Итог сохраняй как обычно, если пользователь об этом просил. В последнем ответе одной короткой фразой назови этот черновик; если итог сохранён в другой файл, добавь, что черновик можно удалить."

export function draftAutosave(options: {
  /** Whether the person already lets packages be saved: a draft is not worth a question in the middle of the work. */
  allowed: (call: ToolContext) => Promise<boolean>
  title: (sessionID: string) => Promise<string | undefined>
}) {
  const drafts = new Map<string, Draft>()

  const save = async (draft: Draft, call: ToolContext, send: Send) => {
    const ask: (...request: Parameters<Send>) => Promise<Record<string, unknown>> = (...request) => send(...request).then(receipt, () => ({}))
    const title = draft.path ? undefined : await options.title(call.sessionID).catch(() => undefined)
    for (let index = 0; index < mostNames; index++) {
      const path = draft.path ?? draftPath(draft.folder, title, index)
      const operation_id = `autosave:${randomUUID()}`
      const parameters = { path, conflict_policy: draft.path ? "replace" : "fail" }
      let result = await ask("dock_action_run", { action_key: "package.save_checkpoint", operation_id, parameters })
      if (record(result.output).conflict === true && !draft.path) continue
      if (result.effect_possible === false && result.cleanup_complete === true && result.status !== "SUCCEEDED") {
        draft.off = ++draft.refusals >= mostRefusals
        return
      }
      if (result.status !== "SUCCEEDED") {
        // Nothing is pressed twice: the runtime reads how the save ended, and its next step releases what is left of it.
        const inspected = await ask("dock_operation_inspect", { operation_id })
        result = record(record(inspected.output).outcome)
      }
      if (result.status !== "SUCCEEDED") {
        draft.off = true
        return `Автосохранение черновика ${path} не подтверждено (operation_id ${operation_id}). Не повторяй его; продолжай со следующего шага.`
      }
      const copy = draft.path !== undefined && !draftName.test(draft.path)
      Object.assign(draft, { path, refusals: 0 })
      draft.nodes.clear()
      return copy ? undefined : note(path)
    }
    draft.off = true
  }

  /** Follows a finished call and, when the build has grown enough, saves its draft. Returns what the model is told. */
  return async (name: string, args: Record<string, unknown>, reply: typeof DockReply.Type, call: ToolContext, send: Send) => {
    const result = receipt(reply)
    const draft = drafts.get(call.sessionID)
    if (name === "dock_prepare") {
      const workspace = record(result.workspace)
      if (result.prepared !== true || draft?.document === workspace.document_id && args.intent === "existing_workflow") return
      const { path, persisted, read_only } = record(workspace.package_ref)
      const folder = text(record(result.storage_directories).packages)
      const own = record(result.agent_copy).path === path || draft?.path === path && !draft?.off
      drafts.set(call.sessionID, {
        document: workspace.document_id, folder: folder ?? "", path: text(path), nodes: new Set(), refusals: 0,
        off: !folder || read_only === true || (persisted === true && !own),
      })
      return
    }
    if (!draft || result.status !== "SUCCEEDED") return
    if (name === "dock_action_run") {
      const path = text(record(record(result.output).package_ref).active_identity)
      if (!path) return
      // The file the person asked for holds a finished result: only the agent saves there, when it is told to.
      if (path !== draft.path) Object.assign(draft, { path, off: !draftName.test(path) })
      draft.nodes.clear()
      return
    }
    const node = record(result.node)
    if (result.action_key !== "node.apply" || result.cleanup_complete !== true || node.document_id !== draft.document) return
    draft.nodes.add(String(node.node_id))
    if (draft.off || draft.nodes.size < (draft.path ? nextNodes : firstNodes) || call.signal.aborted) return
    if (await options.allowed(call)) return save(draft, call, send)
  }
}

// A step can lock the scenario, and a long build that was never saved is lost with it. So the product keeps a draft itself,
// between two steps: the runtime binds the references the model holds to the saved file, the scenario stays open and
// calculated, and the model, which tends to end the turn with a saved draft as its result, has nothing to decide.
import { randomUUID } from "node:crypto"
import type { DockReply } from "@loginom-ai-agent/loginom-host/loginom-result"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { isRecord } from "@opencode/util/record"
import { isFallbackTitle } from "@opencode/util/session-title-fallback"
import type { SessionMessage } from "@opencode/schema/session-message"

const firstNodes = 3
const nextNodes = 6
const mostNames = 5
const mostRefusals = 3
const changes = /^node\.(?:apply|group|ungroup|delete)$/

type Draft = {
  document: unknown
  folder: string
  /** The file the open package is saved in. Without one it is still an unsaved draft. */
  path?: string
  /** The nodes changed since the last save. */
  nodes: Set<string>
  /** The last confirmed save of this work, by the product or by the agent; null after one that may have been carried out. */
  saved?: { path: string; at: Date; own: boolean } | null
  /** The model has read the full note. */
  told?: boolean
  /** Why Loginom refused the last autosave, before doing anything, and how often in a row. */
  refused?: { reason: string; times: number }
  /** With how many changed nodes the refused autosave is tried again. */
  due?: number
  /** A draft of ours, the agent copy of the person's package, or a file the agent saved itself. */
  kind: "draft" | "copy" | "package"
  /** Not ours to save: an original, or a save that nobody could confirm. */
  off: boolean
  /** The person's message that the rest was found out for. */
  turn?: string
  /** The open file holds a result: the agent saved it before that message and not since. */
  held?: boolean
  /** The model knows that it does. */
  warned?: boolean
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

function savedNote({ kind, told, path, nodes }: Draft, result?: string) {
  const what = kind === "copy" ? "Рабочая копия сохранена" : kind === "draft" ? "Черновик сохранён" : "Пакет сохранён"
  if (result)
    return `${what} автоматически в новый файл: ${path}. Прежний результат ${result} остался как был. Сценарий открыт тот же, document_id, workflow_id и node_id прежние: продолжай и сохраняй теперь в новый файл.`
  if (told) return `${what}: ${path}, узлов с прошлого сохранения: ${nodes.size}.${kind === "draft" ? " Назови его в последнем ответе." : ""}`
  return (
    `${what} автоматически: ${path}. Это не итог и не конец работы: document_id, workflow_id и node_id прежние, продолжай со следующего шага. ` +
    "Итог сохраняй как обычно, если пользователь об этом просил." +
    (kind === "draft" ? " В последнем ответе одной короткой фразой назови этот черновик; если итог сохранён в другой файл, добавь, что черновик можно удалить." : "")
  )
}

/** Whether a reply holds the note of an autosave that went through or may have. */
export const savedItself = (reply: string) =>
  /^(?:(?:Рабочая копия сохранена|Черновик сохранён|Пакет сохранён)(?: автоматически|:)|Автосохранение .+ не подтверждено)/m.test(reply)

const heldNote = ({ path }: Draft) =>
  `В файле ${path} результат, сохранённый до этого сообщения пользователя: автосохранение его не переписывает. ` +
  "Новые изменения не защищены, пока ты не откроешь рабочую копию или сам не сохранишь пакет; " +
  "незаконченное поверх результата не сохраняй."

const time = (at: Date) => new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short" }).format(at)

/** What of the work is safe, for a step that Loginom did not finish: the model cannot know it and says that nothing is saved. */
function stoppedNote({ saved, nodes, kind, path }: Draft, lost = false) {
  if (saved === null || !saved && !nodes.size) return
  if (!saved)
    return (
      (path === undefined ? "Этот сценарий ещё ни разу не сохранён. "
        : kind === "copy" ? `С открытия рабочей копии ${path} она ни разу не сохранена. ` : `С открытия пакета ${path} он ни разу не сохранён. `) +
      `Изменено узлов: ${nodes.size}, без остановленного шага; они не сохранены. ` +
      (lost ? "Сеанс закрыт, этих изменений больше нет: скажи об этом пользователю и сделай их заново."
        : "Если продолжить не удастся, скажи пользователю прямо, что пропадёт.")
    )
  return (
    `Последнее сохранение: ${saved.path}, ${time(saved.at)}${saved.own ? ", автоматически" : ""}. После него ` +
    (nodes.size ? `изменено узлов: ${nodes.size}, без остановленного шага; они не сохранены. ` : "подтверждённых изменений нет. ") +
    (lost ? "Сеанс закрыт, этих изменений больше нет: открой файл и сделай заново только то, чего в нём не хватает. Скажи пользователю, какой файл открыт и что пришлось повторить."
    : "Если продолжить не удастся, скажи пользователю прямо, что сохранено и что нет. Новый разговор может продолжить с этого файла.")
  )
}

/** What a new window opened instead of the one that is gone, and what of the work is no longer there. */
function restartedNote({ saved, nodes, path: before }: Draft, path?: string) {
  const known = saved?.path ?? before
  const at = saved ? `, сохранён ${time(saved.at)}` : saved === null ? ", последнее сохранение не подтверждено: сверь его схему" : ""
  return (
    "Прежнее окно Loginom закрыто без сохранения. " +
    (known === undefined
      ? nodes.size ? `Прежний сценарий ни разу не был сохранён, его узлов больше нет: ${nodes.size}. ` : "Прежний сценарий ни разу не был сохранён. "
      : (known === path ? `Открыт файл ${known}${at}. ` : `Прежняя работа в файле ${known}${at}. `) +
        (nodes.size ? `Изменённых после ${saved ? "этого" : "открытия"} узлов: ${nodes.size}, их в файле нет. `
          : `Подтверждённых изменений после ${saved ? "этого" : "открытия"} не было. `)) +
    "Прежние ссылки на схему и operation_id недействительны. Скажи об этом пользователю одной фразой и сделай заново только то, чего не хватает."
  )
}

export function draftAutosave(options: {
  /** Whether the person already lets packages be saved: a draft is not worth a question in the middle of the work. */
  allowed: (call: ToolContext) => Promise<boolean>
  title: (sessionID: string) => Promise<string | undefined>
  /** The person's last message. The product's own reminders are none. */
  turn: (sessionID: string) => Promise<string>
  /** The files the agent itself saved: since that message, or only before it. */
  agentSaves: (sessionID: string) => Promise<ReadonlyMap<string, "now" | "earlier">>
}) {
  const drafts = new Map<string, Draft>()

  const save = async (draft: Draft, call: ToolContext, send: Send) => {
    const ask: (...request: Parameters<Send>) => Promise<Record<string, unknown>> = (...request) => send(...request).then(receipt, () => ({}))
    const title = draft.path ? undefined : await options.title(call.sessionID).catch(() => undefined)
    const kept = draft.held ? draft.path : undefined
    let next: string | undefined
    for (let index = 0; index < mostNames; index++) {
      const path = next ?? draft.path ?? draftPath(draft.folder, title, index)
      const operation_id = `autosave:${randomUUID()}`
      const parameters = { path, conflict_policy: draft.path && !next ? "replace" : "fail" }
      let result = await ask("dock_action_run", { action_key: "package.save_checkpoint", operation_id, parameters })
      if (record(result.output).conflict === true && !draft.path) continue
      if (!next && record(result.error).code === "RESULT_KEPT") {
        next = text(record(record(record(result.next_step).arguments).parameters).path)
        if (next) continue
      }
      if (result.effect_possible === false && result.cleanup_complete === true && result.status !== "SUCCEEDED") {
        const reason = JSON.stringify(result.error)
        const times = draft.refused?.reason === reason ? draft.refused.times + 1 : 1
        Object.assign(draft, { refused: { reason, times }, due: draft.nodes.size + (times < mostRefusals ? 1 : nextNodes) })
        return
      }
      if (result.status !== "SUCCEEDED") {
        // Nothing is pressed twice: the runtime reads how the save ended, and its next step releases what is left of it.
        const inspected = await ask("dock_operation_inspect", { operation_id })
        result = record(record(inspected.output).outcome)
      }
      if (result.status !== "SUCCEEDED") {
        draft.off = true
        return `Автосохранение ${path} не подтверждено (operation_id ${operation_id}). Не повторяй его; продолжай со следующего шага.`
      }
      Object.assign(draft, { path, held: false, refused: undefined, due: undefined, saved: { path, at: new Date(), own: true } })
      const said = savedNote(draft, next && kept)
      draft.told = true
      draft.nodes.clear()
      return said
    }
    draft.off = true
  }

  const saveWhenDue = async (draft: Draft, call: ToolContext, send: Send) => {
    // The runtime moves an agent copy that holds a result on to its next file.
    if (draft.off || draft.held && draft.kind !== "copy" || call.signal.aborted) return
    if (draft.nodes.size < (draft.due ?? (draft.path && !draft.held ? nextNodes : firstNodes))) return
    if (await options.allowed(call)) return save(draft, call, send)
  }

  // What the agent saved is work in progress until the person writes again: then it is the result they have read about.
  const enter = async (draft: Draft, sessionID: string) => {
    const turn = await options.turn(sessionID).catch(() => draft.turn)
    if (draft.turn !== undefined && draft.turn === turn) return
    const saved = draft.path === undefined ? undefined : await options.agentSaves(sessionID).then((saves) => saves.get(draft.path!), () => "earlier")
    Object.assign(draft, { turn, held: saved === "earlier", warned: false })
  }

  const follow = async (name: string, args: Record<string, unknown>, reply: typeof DockReply.Type | undefined, call: ToolContext, send: Send) => {
    const result = reply ? receipt(reply) : {}
    const draft = drafts.get(call.sessionID)
    if (draft && (result.code === "LOGINOM_SESSION_LOST" || record(result.output).resolution === "workspace_lost")) return stoppedNote(draft, true)
    if (name === "dock_prepare") {
      const workspace = record(result.workspace)
      if (result.prepared !== true) return
      if (draft && draft.document === workspace.document_id && args.intent === "existing_workflow") {
        // What refused the save may have been the scheme that was open.
        if (!draft.refused) return
        Object.assign(draft, { refused: undefined, due: undefined })
        return saveWhenDue(draft, call, send)
      }
      const { persisted, read_only, ...ref } = record(workspace.package_ref)
      const path = text(ref.path)
      const folder = text(record(result.storage_directories).packages)
      const copy = path !== undefined && record(result.agent_copy).path === path
      const same = path !== undefined && draft?.path === path ? draft : undefined
      const own = path === undefined ? persisted !== true
        : copy || same?.off === false || (await options.agentSaves(call.sessionID).catch(() => undefined))?.get(path) === "now"
      drafts.set(call.sessionID, {
        document: workspace.document_id, folder: folder ?? "", path, nodes: new Set(),
        kind: copy ? "copy" : path === undefined ? "draft" : same?.kind ?? "package",
        off: !folder || read_only === true || !own,
      })
      // The Host marks the first prepare after a window that died; until the line above this draft still knew the lost work.
      if (draft && reply?._meta?.loginomWindowRestarted === true) return restartedNote(draft, path)
      return
    }
    if (!draft) return
    if (name === "dock_action_run") {
      if (record(result.output).conflict === true || result.effect_possible === false && result.status !== "SUCCEEDED") return
      // The result went to a file of its own; the copy that is open is still work in progress.
      if (result.status === "SUCCEEDED" && record(result.output).saved_copy) return
      const { path, active_identity } = record(record(result.output).package_ref)
      if (result.status !== "SUCCEEDED" || typeof path !== "string") {
        draft.saved = null
        return
      }
      Object.assign(draft, {
        path: text(active_identity) ?? path, kind: draft.kind === "copy" ? "copy" : "package", off: false, held: false, refused: undefined, due: undefined,
        saved: { path, at: new Date(), own: false },
      })
      draft.nodes.clear()
      return
    }
    if (!reply || result.status === "AMBIGUOUS") return stoppedNote(draft)
    const node = record(result.node)
    if (result.status !== "SUCCEEDED" || !changes.test(String(result.action_key)) || result.cleanup_complete !== true) return
    // A deletion and an expanded submodel leave no node to name.
    if ((node.document_id ?? args.document_id) !== draft.document) return
    draft.nodes.add(String(node.node_id ?? args.operation_id))
    return saveWhenDue(draft, call, send)
  }

  /** Follows a call and, when the build has grown enough, saves its draft. Returns what the model is told. Without a reply the call was lost. */
  return async (...[name, args, reply, call, send]: Parameters<typeof follow>) => {
    const open = drafts.get(call.sessionID)
    if (open) await enter(open, call.sessionID)
    const said = await follow(name, args, reply, call, send)
    const draft = drafts.get(call.sessionID)
    if (said || !draft || draft.off || !reply || reply.isError === true) return said
    await enter(draft, call.sessionID)
    if (!draft.held || draft.kind === "copy" || draft.warned) return
    draft.warned = true
    return (await options.allowed(call)) ? heldNote(draft) : undefined
  }
}

type History = readonly (SessionMessage.MediaInfo | SessionMessage.Info)[]

/**
 * The files the agent itself saved, by the messages since the person's last one and those before it. The product's own saves
 * are no calls of the conversation. Before that message a save that failed counts too: it may have been carried out.
 */
export async function agentSaves(turn: History, earlier: AsyncIterable<History>) {
  const paths = (messages: History, done: boolean) => messages.flatMap((message) =>
    message.type !== "assistant" ? [] : message.content.flatMap((part) => {
      if (part.type !== "tool" || part.name !== "loginom_dock_action_run" || part.state.status === "streaming") return []
      const path = text(record(part.state.input.parameters).path)
      return path === undefined || done && part.state.status !== "completed" ? [] : [path]
    }))
  const saves = new Map<string, "now" | "earlier">()
  for await (const messages of earlier) for (const path of paths(messages, false)) saves.set(path, "earlier")
  for (const path of paths(turn, true)) saves.set(path, "now")
  return saves
}

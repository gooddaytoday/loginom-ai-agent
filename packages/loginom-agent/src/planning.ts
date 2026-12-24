// Planning: OpenCode's `plan` agent in the product. OpenCode lets that agent read everything and denies it only file
// edits, with instructions for code. Here a session that plans reads data, packages and help and changes nothing: not in
// Loginom, not on this computer, not outside, whatever «Разрешения» allow. A subagent of a planning session plans too.
// The product plugin hides what planning may not use and rejects a call that names it anyway, as `access.ts` does for a
// task's profile; both ask `planningCall`.
import type { SessionContext } from "@opencode/plugin/promise/session"
import { connectionRequiredTool } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { isRecord } from "@opencode/util/record"
import { local } from "./access"
import { skillDraftTool } from "./conversation-skill"
import { packageInspectTool, packageReviewReportTool } from "./package-review-contract"
import { readPlan } from "./plan-contract"

export const planner = "plan"
/** The kept grant of a package review that a plan needed. */
export const plannedReview = "package-review:plan"

// Everything planning may call, by the model-facing name. A tool that is not here, such as a new one or one of an MCP
// server, is refused: nobody has said that it only reads.
const reads: ReadonlySet<string> = new Set([
  "read",
  "glob",
  "grep",
  "webfetch",
  "websearch",
  "question",
  "todowrite",
  "skill",
  "subagent",
  skillDraftTool,
  connectionRequiredTool,
  packageInspectTool,
  packageReviewReportTool,
  ...local,
  "loginom_file_profile",
  "loginom_file_scan",
  ...[
    "action_describe",
    "workspace_observe",
    "operation_inspect",
    "node_status",
    "node_wait",
    "storage_list",
    "artifact_delivery_status",
  ].map((name) => `loginom_dock_${name}`),
])

// These read or change by their input. Opening a package shows it in the window of Loginom and puts away the one that is
// there, so planning reads a saved package headless, and rebinds only the window this conversation already works in.
const byInput: Readonly<Record<string, (input: Readonly<Record<string, unknown>>) => boolean>> = {
  loginom_dock_node_read: (input) => (input.execution ?? "existing") === "existing",
  loginom_dock_prepare: (input) =>
    input.intent === "existing_workflow" && input.graph_navigation === undefined && input.copy_for_edit !== true,
}

/** Whether planning may offer `tool`, and with its `input`, call it. */
export function planningCall(tool: string, input?: unknown) {
  if (reads.has(tool)) return true
  if (!Object.hasOwn(byInput, tool)) return false
  return input === undefined || byInput[tool](isRecord(input) ? input : {})
}

const refusal =
  "Идёт планирование: пакет не меняется. Действие не выполнено. Впиши его шагом в план: построение начнёт пользователь."

/** What the model and the person read instead of a refused call. */
export const planningRefusal = (tool: string) =>
  tool === "loginom_dock_prepare" ? `${refusal} Сохранённый пакет прочитай через ${packageInspectTool}.` : refusal

/** For clients, beside `declined`, `denied` and `policy` of `./permissions`. */
export const planningRefusalMetadata = { permissionDenied: true, permissionRefusal: "planning" }

/** The instructions of planning, in place of OpenCode's for code. Clients show the answer by `./plan-contract`. */
export const planningStarted = `<system-reminder>
Идёт планирование. Итог этого режима — план работы, согласованный с пользователем; саму работу ты выполнишь после. Пакеты, файлы и внешние системы сейчас только читаются: инструменты, которые их меняют, появятся с началом построения.

1. Изучи то, от чего зависит план. Файл с данными — loginom_file_profile. Сохранённый пакет — ${packageInspectTool}. Пакет, открытый в этом разговоре, — loginom_dock_workspace_observe. Что умеет узел — loginom_dock_action_describe с его типом и справка Loginom. Эти инструменты открывает skill: loginom-automation для сценария и правки пакета, package-review для разбора чужого. Возьми из skill знания, его шаги сборки оставь на выполнение.
2. Спроси через question то, чего нет ни в данных, ни в просьбе и от чего меняется план: не больше трёх вопросов, у каждого готовые варианты, первый — рекомендуемый. Остальное реши сам.
3. Ответь планом целиком, в этой форме:

    ## План: продажи по магазинам
    ### На входе
    - Продажи.csv, 1 240 строк. Даты записаны текстом, их нужно преобразовать.
    ### Шаги сценария
    1. Загрузить файл и исправить тип даты.
    2. Убрать возвраты: строки с отрицательной суммой.
    ### Что получится
    - Пакет «Продажи по магазинам». Проверка: сумма по месяцам равна сумме файла без возвратов.
    ### Нужно решить
    - Считать ли магазин «Склад», у которого нет продаж? Предлагаю не считать.

   По заголовку «## План: …» и нумерованному списку приложение узнаёт план. Язык — язык пользователя; если он не русский, заголовок начинается с «## Plan: ». Слова — для человека, который сам сценарий не строит. Шаг — одно законченное действие и зачем оно нужно, в порядке выполнения. Каждый шаг опирается на узел или инструмент, описание которого ты прочитал; для чего такого нет, стоит в «Нужно решить». Там же допущения, каждое с предложенным вариантом; решать нечего — раздела нет.

План готов, когда по нему работу собрал бы другой исполнитель, ничего не спрашивая. У дашборда, отчёта, документа и правки пакета форма та же, шаги — их страницы, разделы и правки.

На поправку ответь новым планом целиком. На просьбу сразу выполнить ответь, что начнёшь, когда пользователь нажмёт «Построить по плану» (в терминале — выберет агента build).
</system-reminder>`

/** What the agent reads once planning is off. */
export const planningEnded = `<system-reminder>
Планирование закончено, его ограничения сняты. Просьбу строить по плану выполняй по последнему плану этого разговора:

1. Если есть todowrite, первым вызовом запиши в него шаги плана теми же словами: по ним пользователь видит ход работы. Начатый шаг — in_progress, сделанный сразу отмечай completed.
2. Открой skill для этой работы: сценарий и правка пакета — loginom-automation.
3. Вопрос из «Нужно решить», на который пользователь не ответил, реши предложенным вариантом и назови его в ответе.

Слова пользователя важнее плана. Отступил от плана — скажи, где и почему.
</system-reminder>`

// OpenCode adds its reminders itself when the agent changes and again when a compaction or a revert took them away
// (`core/src/plugin/plan.ts`). It looks for its own text, so the product changes only what the model receives.
const started = "<system-reminder>\nYou are in Plan mode."
const ended = "<system-reminder>\nYou are NO LONGER in Plan mode."

export function planningReminders(messages: SessionContext["messages"]): SessionContext["messages"] {
  return messages.map((message) => {
    if (message.role !== "user" || message.content.length !== 1) return message
    const part = message.content[0]
    if (part?.type !== "text") return message
    const text = part.text.startsWith(started) ? planningStarted : part.text.startsWith(ended) ? planningEnded : undefined
    return text ? { ...message, content: [{ type: "text", text }] } : message
  })
}

// A compaction replaces the conversation with a summary, which need not repeat the plan. The plugin keeps the last one
// and gives it back while the request no longer has it.
const longest = 12_000
export const planKey = (sessionID: string) => `plan/${sessionID}`

type Turn = readonly { readonly type: string; readonly agent?: string; readonly content?: unknown }[]

/**
 * What to keep after a turn of the `plan` agent: the last answer in the form of a plan. It need not be the last of the
 * turn: OpenCode's reminder, when it comes late, asks the model once more. An answer without the form, such as an
 * explanation, is kept only while no plan is.
 */
export function planToKeep(kept: unknown, turn: Turn) {
  const answers = turn.flatMap((message) => {
    if (message.type !== "assistant" || message.agent !== planner || !Array.isArray(message.content)) return []
    const text = message.content.flatMap((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    return text.join("").trim() || []
  })
  const before = typeof kept === "string" ? kept : undefined
  const plan = answers.findLast((answer) => readPlan(answer) !== undefined)
  if (plan) return plan.slice(0, longest)
  return before && readPlan(before) ? before : (answers.at(-1)?.slice(0, longest) ?? before)
}

/** The kept plan as a system text, or nothing while the request still has it. */
export function planReturned(plan: unknown, messages: SessionContext["messages"]) {
  if (typeof plan !== "string" || !plan) return
  const present = messages.some(
    (message) =>
      message.role === "assistant" && message.content.some((part) => part.type === "text" && part.text.includes(plan)),
  )
  if (present) return
  return `Последний план этого разговора; часть разговора с ним сжата. Если пользователь просит о другом, план не действует.\n\n${plan}`
}

/** Whether a to-do list leaves nothing of its plan to do. */
export const planDone = (input: unknown) =>
  isRecord(input) &&
  Array.isArray(input.todos) &&
  input.todos.length > 0 &&
  input.todos.every((todo) => isRecord(todo) && (todo.status === "completed" || todo.status === "cancelled"))

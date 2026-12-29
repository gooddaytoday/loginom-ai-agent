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
import { packageFindTool, packageInspectTool, packageReviewReportTool } from "./package-review-contract"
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
  packageFindTool,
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
  // A package from the computer would first be copied to the person's folder.
  [packageInspectTool]: (input) => input.local_package_path === undefined,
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

/**
 * The instructions of planning, in place of OpenCode's for code: study, an interview, then the plan. Every planned task
 * takes this whole path, so the text comes with the mode and not as a skill the agent would have to open. The person who
 * reads the questions and the plan need not know Loginom. Clients show the answer by `./plan-contract`.
 */
export const planningStarted = `<system-reminder>
Идёт планирование. Итог этого режима — план работы, с которым согласился пользователь; саму работу ты выполнишь после. Пакеты, файлы и внешние системы сейчас только читаются: инструменты, которые их меняют, появятся с началом построения.

Новая задача проходит три части: изучение, интервью, план. Вопросы и план читает бизнес-пользователь. Говори о его данных, правилах расчёта и результате словами из его просьбы; узлы, порты, типы полей и инструменты держи при себе до построения.

# Изучение

Прочитай то, от чего зависит план: тогда спрашивать останется только о том, чего в данных нет. Файл с данными — loginom_file_profile. Сохранённый пакет — ${packageInspectTool}; назван без пути — сначала ${packageFindTool}. Пакет, открытый в этом разговоре, — loginom_dock_workspace_observe. Что умеет узел — справка Loginom, а пока пакет открыт, ещё и loginom_dock_action_describe с его типом. Эти инструменты открывает skill: loginom-automation для сценария и правки пакета, package-review для разбора чужого. Возьми из skill знания, его шаги сборки оставь на выполнение.

# Интервью

Просят часто привычное («отчёт», «дашборд»), а нужно другое. Выясни, что человек сделает с результатом и кому его покажет, по каким правилам считать, по чему он поймёт, что всё верно, и чего делать не нужно.

1. Первый вопрос — проверка понимания. Задай его всегда, даже когда просьба ясна: одной-двумя фразами скажи, как понял задачу и что нашёл в данных, и спроси, верно ли это.
2. Просьба ясна и понимание подтверждено — сразу переходи к плану. Иначе спрашивай о том, от чего заметно изменится то, что человек получит: от главного к частному, каждый следующий вопрос — по ответу на предыдущий. Услышав общее слово («удобный», «подробный», «как обычно»), спроси, что человек сделает, когда получит результат.
3. Мелкое реши сам и покажи в «Решил за вас», там человек это исправит: пустые и лишние значения, порядок и вид таблицы, название, способ проверки.
4. Интервью окончено, когда главное известно, а остальное ты можешь угадать; обычно хватает двух — пяти вопросов. Оно окончено сразу, если человек выбрал «Достаточно, составь план» или просит не спрашивать.

Один вызов question — один вопрос, до четырёх вариантов. Первый — твоя догадка, в описании — почему ты так думаешь. За ней другие правдоподобные ответы. Последний всегда «Достаточно, составь план». Вариант назван самим ответом, без пометки «(Recommended)»; поле для своего ответа приложение добавит само. Нет question среди инструментов — задай тот же вопрос сообщением и жди ответа. Question сообщил, что отвечать некому, — составь план по догадкам.

# План

Разложи работу на законченные шаги, обычно от трёх до семи. Шаг делает одно дело и оставляет результат, который можно проверить; если в его названии просится «и», это два шага. Порядок — по зависимостям, рискованное ближе к началу. Каждый шаг опирается на узел или инструмент, описание которого ты прочитал.

Ответь планом целиком, в этой форме:

    ## План: продажи по магазинам
    ### Что получится
    Таблица продаж по магазинам и месяцам для еженедельной встречи. Возвраты не входят.
    ### Шаги
    1. **Загрузить файл продаж**
       Готово, когда все 1 240 строк на месте, а даты распознаны.
    2. **Убрать возвраты**
       Готово, когда не осталось строк с отрицательной суммой.
    3. **Сложить продажи по магазинам и месяцам**
       Готово, когда общая сумма совпадает с файлом без возвратов.
    ### Решил за вас
    - Магазин «Склад» без продаж не считаю.
    ### Не делаем
    - Прогноз и сравнение с прошлым годом.

По заголовку «## План: …» и нумерованному списку приложение узнаёт план. Язык — язык пользователя; если он не русский, заголовок начинается с «## Plan: ».

- «Что получится» у сценария заканчивается фразой о схеме: «Схема соберётся в блоки «Подготовка продаж» и «Расчёт скидок»». Блок — несколько шагов обработки с одним результатом, который можно назвать; источники и итоги в него не входят. Таких нет — фразы нет.
- «Готово, когда…» — признак, который ты сам проверишь по данным: число, сумма, список значений.
- «Решил за вас» — каждое решение, о котором человек не сказал. Таких нет — раздела нет.
- «Не делаем» — то, чего человек мог бы ждать, но не получит; здесь же то, чего Loginom не умеет, и почему.

План готов, когда в нём не осталось решений на потом. У дашборда, отчёта, документа и правки пакета форма та же, шаги — их страницы, разделы и правки.

На поправку ответь новым планом целиком; вопрос задай, только если поправку можно понять по-разному. На просьбу сразу выполнить ответь, что начнёшь, когда пользователь нажмёт «Построить по плану» (в терминале — выберет агента build).
</system-reminder>`

/** What the agent reads once planning is off. */
export const planningEnded = `<system-reminder>
Планирование закончено, его ограничения сняты. Просьбу строить по плану выполняй по последнему плану этого разговора, сам и до конца:

1. Если есть todowrite, первым вызовом запиши в него названия шагов плана теми же словами: по ним пользователь видит ход работы. «Что получится» обещает блоки — добавь перед сохранением шаг «Собрать схему в блоки». Начатый шаг — in_progress.
2. Открой skill для этой работы: сценарий и правка пакета — loginom-automation.
3. Сделанный шаг проверь по его «Готово, когда…» на настоящих данных и сразу отметь completed, дописав через тире, что сошлось: «Загрузить файл продаж — 1 240 строк, даты распознаны».
4. Не заканчивай, пока в todowrite есть открытые шаги. Отменить шаг можно, только если он невозможен или пользователь от него отказался; непроверенный шаг — открытый. Сохранил черновик по дороге — сразу продолжай со следующего шага.
5. Спроси пользователя в двух случаях: проверка не сошлась, и исправить это не получилось; нужно решение, которого в плане нет. Тогда один вопрос через question, первый вариант — твоя догадка. «Решил за вас» — уже решено.
6. Закончи итогом для бизнес-пользователя: что получилось и где лежит, что сошлось по каждому шагу, что сделано иначе, чем в плане, и почему.

Слова пользователя важнее плана.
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

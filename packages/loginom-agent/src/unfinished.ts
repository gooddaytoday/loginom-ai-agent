// The end of a turn that left its own to-do list undone. A model, above all at a low effort, may save a draft halfway
// and report it as the result, although nothing stopped it. The to-do list is what it promised, and the person follows
// the work by it, so the service keeps the same execution working instead of leaving that to the person. A fix from the
// review card owes one thing more: what came of each finding.
import type { SessionDomain } from "@opencode/plugin/promise/session"
import { isRecord } from "@opencode/util/record"
import { isOffer, packageFixReportTool, type PackageFixReport } from "./package-review-contract"
import { planner, planningCall } from "./planning"
import { facts, stepShown, type Attempt } from "./step-attempts"

type Messages = Awaited<ReturnType<SessionDomain["turnMessages"]>>
type Call = Extract<Extract<Messages[number], { type: "assistant" }>["content"][number], { type: "tool" }>

export const unfinishedSource = "loginom.unfinished"
export const calledOffSource = "loginom.called-off"
export const fixReportSource = "loginom.fix-report"
const mostRounds = 10

/** Whether the agent has a reason to end the turn: a refusal, a failure, or a card that waits for the person. */
const blocked = (call: Call) => {
  if (call.state.status !== "completed") return true
  const status = facts(call)?.status
  return (status !== undefined && status !== "SUCCEEDED") || awaitsConnection(call)
}

const awaitsConnection = (call: Call) =>
  call.state.status === "completed" && call.state.metadata?.connectionRequired === true

const acceptedReport = (call: Call) => call.name === packageFixReportTool && call.state.status === "completed"

const uncheckedRefusal = "Not accepted yet: "
const untriedRefusal = "Not finished yet: "

const refusedReport = (call: Call, refusal: string) =>
  call.name === packageFixReportTool && call.state.status === "error" && call.state.error.message.startsWith(refusal)

/** Whether Loginom refused this step or it ended without success, in its own reply or in the one that waited for it. */
const stepRefused = (calls: readonly Call[], operationID?: string) =>
  !!operationID &&
  calls.some(
    (call) =>
      blocked(call) &&
      (facts(call)?.operationId === operationID ||
        (call.state.status !== "streaming" && call.state.input.operation_id === operationID)),
  )

/**
 * Why a report may not call an edit failed yet. The person chose it on the card, and a model, above all at a low effort,
 * may do the first of the edits, save the copy and report the rest as failed without a single step on them. So `failed`
 * needs the step that Loginom refused. Without one the report comes back: again after each edit done meanwhile, because
 * the rest was not reached yet, and once more if nothing was done at all. An edit that was worked on after that and still
 * is not there has been tried. The card must not stay without a result, so a turn that was reminded of its report, or
 * whose last step failed, is not sent back.
 */
export function untriedReport(messages: Messages, report: PackageFixReport) {
  if (messages.some((message) => message.type === "synthetic" && message.metadata?.source === fixReportSource)) return
  const calls = messages.flatMap((message) =>
    message.type === "assistant" ? message.content.flatMap((part) => (part.type === "tool" ? [part] : [])) : [],
  )
  const works = calls.filter(
    (call) =>
      call.name.startsWith("loginom_") &&
      call.name !== packageFixReportTool &&
      (call.state.status === "streaming" || !planningCall(call.name, call.state.input)),
  )
  const last = works.at(-1)
  const untried = report.items.flatMap((item) =>
    item.status === "failed" && !stepRefused(calls, item.checkedBy) ? [item.findingId] : [],
  )

  if (!untried.length || (last && blocked(last))) return
  const refusals = calls.filter((call) => refusedReport(call, untriedRefusal))
  const previous = refusals.at(-1)

  if (previous) {
    const items = previous.state.status !== "streaming" && Array.isArray(previous.state.input.items) ? previous.state.input.items : []
    const advanced = items.some((item) => isRecord(item) && item.status === "failed" && !untried.includes(String(item.findingId)))
    const worked = last && calls.indexOf(last) > calls.indexOf(previous)

    if (refusals.length >= mostRounds || (!advanced && (worked || refusals.length > 1))) return
  }

  return `${untriedRefusal}no step of this turn tried ${untried.join(", ")}. "failed" is for an edit that Loginom refused or that proved impossible, not for one left for later: the person chose it on the card. Do each of them now, one after another: make the edit in the copy, check its result, save the copy, then report again. If Loginom refuses an edit, put the operation_id of that step in checkedBy and say in text what was refused.`
}

/**
 * Why a report may not leave edits unchecked yet. The check is mostly possible and only skipped, and otherwise the person
 * has to ask for it from the card. It is asked for once per turn, and not after the reminder about a missing report: a
 * second refusal could leave the card without any result. An edit sent back this way becomes `fixed` only by a step begun
 * after that, not by a new name for the same knowledge. Names of nodes and blocks are not sent back: Loginom's answer to
 * the rename or the grouping is their proof, and nothing is run for the look of the diagram.
 */
export function uncheckedReport(messages: Messages, report: PackageFixReport) {
  const refused = messages.findIndex((message) => message.type === "assistant" && message.content.some(refusedUnchecked))
  if (refused >= 0) {
    const message = messages[refused]
    const items = (message.type === "assistant" ? message.content : []).flatMap((part) =>
      refusedUnchecked(part) && Array.isArray(part.state.input.items) ? part.state.input.items.filter(isRecord) : [],
    )
    const sentBack = items.filter(needsCheck).map((item) => item.findingId)
    const renamed = report.items.find(
      (item) =>
        item.status === "fixed" &&
        sentBack.includes(item.findingId) &&
        !stepShown(messages.slice(refused + 1), item.checkedBy ?? ""),
    )
    return (
      renamed &&
      `Finding ${renamed.findingId} was unchecked in the report before: "fixed" now needs checkedBy of a step you began after it and that showed the result. If there is none, the status stays "unchecked".`
    )
  }
  const ids = report.items.filter(needsCheck).map((item) => item.findingId)
  if (!ids.length || messages.some((message) => message.type === "synthetic" && message.metadata?.source === fixReportSource))
    return
  return `${uncheckedRefusal}no step showed the result of ${ids.join(", ")}. Check each of these edits now, save the copy if the check changed it, then report again. A row count proves nothing: read the rows of the very case the finding names. Read a small result whole (sample_rows); in a large one, filter the case with a helper node «Проверка: …» and delete it after reading. If the final node cannot be read, read the node the edit changed. An edit stays "unchecked" only if the data has no such case or Loginom refused the check; its text then says which.`
}

const needsCheck = (item: { status?: unknown; findingId?: unknown }) =>
  item.status === "unchecked" && !isOffer(item.findingId)

function refusedUnchecked(part: { type: string }): part is Call & { state: Extract<Call["state"], { status: "error" }> } {
  const call = part as Call
  return (
    part.type === "tool" &&
    refusedReport(call, uncheckedRefusal)
  )
}

/**
 * The steps still to do when a turn ends by the model's own choice, or nothing when the turn may end: it changed
 * nothing, as an answer to a question; its last call says why it stops; it asks the person something; it has reported
 * its fix; or it was sent back already and has done nothing since.
 */
export const unfinishedSteps = (messages: Messages) => ending(messages)?.open

/**
 * The steps the model called off in a turn that otherwise may end. Calling a step off is also the easy way out of one
 * whose check is missing, so the model is asked about it once.
 */
export function calledOffSteps(messages: Messages) {
  if (messages.some((message) => message.type === "synthetic" && message.metadata?.source === calledOffSource)) return
  return ending(messages)?.calledOff
}

function ending(messages: Messages): { open?: string[]; calledOff?: string[] } | undefined {
  let steps: string[] = []
  let calledOff: string[] = []
  let agent: string | undefined
  let last: Call | undefined
  let text = ""
  let changed = false
  let moved = true
  let rounds = 0
  for (const message of messages) {
    if (message.type === "synthetic" && message.metadata?.source === unfinishedSource) {
      rounds++
      moved = false
    }
    if (message.type !== "assistant") continue
    agent = message.agent
    text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
    for (const part of message.content) {
      if (part.type !== "tool") continue
      const input = part.state.status === "streaming" || !isRecord(part.state.input) ? {} : part.state.input
      if (part.name === "todowrite") {
        if (part.state.status === "completed" && Array.isArray(input.todos)) {
          const named = (...statuses: unknown[]) =>
            (input.todos as unknown[]).flatMap((todo) =>
              isRecord(todo) && statuses.includes(todo.status) ? [String(todo.content)] : [],
            )
          steps = named("pending", "in_progress")
          calledOff = named("cancelled")
        }
        continue
      }
      // A report ends the work. It changes nothing itself, and its refusal is no reason to stop.
      if (acceptedReport(part)) return
      if (part.name === packageFixReportTool) continue
      last = part
      if (part.state.status === "completed" && !planningCall(part.name, input)) changed = moved = true
    }
  }
  if (!changed || agent === planner || !last || blocked(last) || text.trimEnd().endsWith("?")) return
  if (steps.length) return moved && rounds < mostRounds ? { open: steps } : undefined
  return calledOff.length ? { calledOff } : undefined
}

/** What the model reads after a second failure of a read, until that read succeeds. The next failure ends the turn. */
export function repeatedReadReminder(reads: readonly Attempt[]) {
  const names = reads.map(({ call }) => {
    const source = call.state.status === "streaming" ? undefined : call.state.input.source_operation_id
    return call.name + (typeof source === "string" ? ` (source_operation_id: ${source})` : "")
  })
  return `<system-reminder>
Чтение отказало дважды: ${names.join(", ")}. Не повторяй его: следующий такой отказ остановит работу. Проверь результат иначе, например прочитай соседний узел или другой порт, либо переходи к следующему пункту и скажи в итоге, что осталось непроверенным.
</system-reminder>`
}

export const unfinishedReminder = (steps: readonly string[]) => `<system-reminder>
Работа не закончена. В списке дел остались шаги: ${steps.map((step) => `«${step}»`).join(", ")}. Сохранённый черновик — не итог.

Продолжай с первого из них прямо сейчас и доведи работу до конца. Не удаётся одним способом — попробуй другой. Нужно решение пользователя — задай один вопрос через question.
Шаг уже сделан — отметь его completed. Шаг не нужен, невозможен или правила навыка велят остановиться — отметь его cancelled и объясни в итоге почему. Итог дай, когда открытых шагов не останется.
</system-reminder>`

export const calledOffReminder = (steps: readonly string[]) => `<system-reminder>
Ты отменил шаги: ${steps.map((step) => `«${step}»`).join(", ")}. Отменить можно только то, что невозможно, запрещено правилами навыка или от чего отказался пользователь.

Остальное доделай сейчас: верни шагу in_progress, выполни недостающее, проверь результат на данных и отметь completed. Если все шаги отменены по праву, повтори итог для пользователя без изменений.
</system-reminder>`

/**
 * Whether a fix from the review card ends without its report. It is asked for once, however the turn ends: a failure or a
 * question is what the card has to show too. Work that never began has nothing to report, and the connection card
 * continues this same turn, which a reminder would prevent.
 */
export function fixReportOwed(messages: Messages) {
  if (messages.some((message) => message.type === "synthetic" && message.metadata?.source === fixReportSource)) return false
  const answers = messages.flatMap((message) => (message.type === "assistant" ? [message] : []))
  const calls = answers.flatMap((message) =>
    message.content.flatMap((part) => (part.type === "tool" && part.name !== "todowrite" ? [part] : [])),
  )
  const last = calls.at(-1)
  if ((last && awaitsConnection(last)) || calls.some(acceptedReport) || answers.at(-1)?.agent === planner) return false
  return calls.some(
    (call) =>
      call.name.startsWith("loginom_") &&
      call.name !== packageFixReportTool &&
      call.state.status !== "streaming" &&
      !planningCall(call.name, call.state.input),
  )
}

export const fixReportReminder = `<system-reminder>
Исправление закончено без отчёта: на карточке не видно, что вышло с каждым замечанием. Вызови ${packageFixReportTool} прямо сейчас, по одному пункту на каждое. Правка, результат которой не показал ни один шаг, — unchecked; пробовал, а правки в копии нет — failed. К чему не приступал, сделай сейчас.
Последним сообщением повтори итог для пользователя, а если ждёшь его ответа — вопрос.
</system-reminder>`

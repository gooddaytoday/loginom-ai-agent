// The end of a turn that left its own to-do list undone. A model, above all at a low effort, may save a draft halfway
// and report it as the result, although nothing stopped it. The to-do list is what it promised, and the person follows
// the work by it, so the service keeps the same execution working instead of leaving that to the person.
import type { SessionDomain } from "@opencode/plugin/promise/session"
import { isRecord } from "@opencode/util/record"
import { planner, planningCall } from "./planning"
import { facts } from "./step-attempts"

type Messages = Awaited<ReturnType<SessionDomain["turnMessages"]>>
type Call = Extract<Extract<Messages[number], { type: "assistant" }>["content"][number], { type: "tool" }>

export const unfinishedSource = "loginom.unfinished"
const mostRounds = 10

/** Whether the agent has a reason to end the turn: a refusal, a failure, or a card that waits for the person. */
const blocked = (call: Call) => {
  if (call.state.status !== "completed") return true
  const status = facts(call)?.status
  return (status !== undefined && status !== "SUCCEEDED") || call.state.metadata?.connectionRequired === true
}

/**
 * The steps still to do when a turn ends by the model's own choice, or nothing when the turn may end: it changed
 * nothing, as an answer to a question; its last call says why it stops; it asks the person something; or it was sent
 * back already and has done nothing since.
 */
export function unfinishedSteps(messages: Messages): string[] | undefined {
  let steps: string[] = []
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
        if (part.state.status === "completed" && Array.isArray(input.todos))
          steps = input.todos.flatMap((todo) =>
            isRecord(todo) && (todo.status === "pending" || todo.status === "in_progress") ? [String(todo.content)] : [],
          )
        continue
      }
      last = part
      if (part.state.status === "completed" && !planningCall(part.name, input)) changed = moved = true
    }
  }
  if (!steps.length || !changed || !moved || rounds >= mostRounds || agent === planner) return
  if (!last || blocked(last) || text.trimEnd().endsWith("?")) return
  return steps
}

export const unfinishedReminder = (steps: readonly string[]) => `<system-reminder>
Работа не закончена. В списке дел остались шаги: ${steps.map((step) => `«${step}»`).join(", ")}. Сохранённый черновик — не итог.

Продолжай с первого из них прямо сейчас и доведи работу до конца. Не удаётся одним способом — попробуй другой. Нужно решение пользователя — задай один вопрос через question.
Шаг уже сделан — отметь его completed. Шаг не нужен, невозможен или правила навыка велят остановиться — отметь его cancelled и объясни в итоге почему. Итог дай, когда открытых шагов не останется.
</system-reminder>`

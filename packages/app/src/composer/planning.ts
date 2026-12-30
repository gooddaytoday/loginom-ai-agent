import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { readPlan } from "@loginom-ai-agent/loginom-agent/plan"
import { isAttachment, promptLength } from "./prompt-parts"
import type { ContentPart, Prompt } from "./schema"

/** The agent that studies and proposes a plan while the server refuses every change. */
export const planner = "plan"

/** What the open conversation offers for its finished plan; the plan's buttons run the same commands. */
export const planCommands = { build: "plan.build", revise: "plan.revise" }

/** The agent the conversation worked with before planning, so leaving the mode returns to it. */
export function agentBeforePlanning(messages: readonly SessionMessageInfo[]) {
  const last = messages.findLast((message) => message.type === "assistant" && message.agent !== planner)

  return last?.type === "assistant" ? last.agent : undefined
}

/** A finished answer of the planning agent, whether or not it has the form of a plan. */
export function isPlanAnswer(message: SessionMessageAssistant) {
  return message.agent === planner && message.finish === "stop" && !message.error
}

/** The plan an answer holds, or nothing when the model kept to another form. */
export function planOf(message: SessionMessageAssistant) {
  if (!isPlanAnswer(message)) return

  return readPlan(message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""))
}

/**
 * The answer of the planning agent the conversation waits on: the person sent nothing since. The server may ask the
 * model once more after a plan, so the turn's plan stands before a shorter answer that follows it.
 */
export function waitingPlan(messages: readonly SessionMessageInfo[]) {
  const answers = messages
    .slice(messages.findLastIndex((message) => message.type === "user") + 1)
    .flatMap((message) => (message.type === "assistant" ? [message] : []))
  const last = answers.at(-1)

  if (last && isPlanAnswer(last)) return answers.findLast(planOf) ?? last
}

/** Whether these steps carry out the plan agreed on just before their turn: the first request after it, by another agent. */
export function followsPlan(messages: readonly SessionMessageInfo[], steps: readonly SessionMessageAssistant[]) {
  const first = steps[0]

  if (!first || first.agent === planner) return false
  const before = messages.slice(0, messages.findIndex((message) => message.id === first.id))
  const request = before.findLastIndex((message) => message.type === "assistant") + 1
  const last = before[request - 1]

  return last?.type === "assistant" && isPlanAnswer(last) && before.slice(request).some((message) => message.type === "user")
}

/** The request to build, with the person's own draft after it. A request a failed send gave back is not repeated. */
export function withBuildRequest(draft: Prompt, request: string): Prompt {
  const first = draft[0]

  if (first?.type === "text" && first.content.trimStart().startsWith(request)) return draft
  const lead = promptLength(draft) ? `${request} ` : request

  return [
    { type: "text", content: lead, start: 0, end: lead.length },
    ...draft.flatMap<ContentPart>((part) =>
      isAttachment(part)
        ? [part]
        : part.content
          ? [{ ...part, start: part.start + lead.length, end: part.end + lead.length }]
          : [],
    ),
  ]
}

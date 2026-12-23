import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { currentTodo, sessionTodos } from "@opencode/session-ui/todos"
import { Option } from "effect"
import { decodeProgress } from "./step-phrase"

/** How far the latest request has got: whole minutes spent, and the plan's step under way when there is a plan. */
export function workProgress(messages: readonly SessionMessageInfo[], now: number) {
  const start = messages.findLastIndex((message) => message.type === "user")
  const prompt = messages[start]

  if (!prompt) return

  const minutes = Math.max(0, Math.floor((now - prompt.time.created) / 60_000))
  const todos = sessionTodos(messages.slice(start)).filter((todo) => todo.status !== "cancelled")
  const current = currentTodo(todos)

  if (!current) return { minutes }

  return { minutes, step: todos.indexOf(current) + 1, total: todos.length }
}

/**
 * The one thing the agent is doing now, the most telling first: a named step under way, then the phase Loginom reports,
 * then whatever else runs. Looking around never hides a running step.
 */
export function liveWork(
  messages: readonly SessionMessageInfo[],
  name: (tool: SessionMessageAssistantTool) => { text: string; minor?: true } | undefined,
) {
  const answers = messages
    .slice(messages.findLastIndex((message) => message.type === "user") + 1)
    .flatMap((message) => (message.type === "assistant" ? [message] : []))
  const running = answers
    .flatMap((message) => message.content)
    .flatMap((part) =>
      part.type === "tool" && (part.state.status === "running" || part.state.status === "streaming") ? [part] : [],
    )
    .reverse()
  const progress = running.flatMap((tool) =>
    tool.state.status === "running" ? Option.toArray(decodeProgress(tool.state.metadata?.loginomStep)) : [],
  )
  const stalled = progress.some((step) => step.stalledSince !== null)
  const names = running.flatMap((tool) => {
    const named = name(tool)

    return named ? [named] : []
  })
  const telling = names.find((named) => !named.minor)

  if (telling) return { kind: "call" as const, text: telling.text, stalled }

  if (progress[0]) return { kind: "phase" as const, phase: progress[0].phase, stalled }

  if (names[0]) return { kind: "call" as const, text: names[0].text, stalled }

  return { kind: answers.at(-1)?.content.at(-1)?.type === "text" ? ("writing" as const) : ("thinking" as const), stalled }
}

/** The path of the file a delivery sends: the delivery names only the artifact an earlier call admitted. */
export function admittedPath(messages: readonly SessionMessageInfo[], artifactID: string) {
  return messages
    .flatMap((message) => (message.type === "assistant" ? message.content : []))
    .flatMap((part) => {
      if (part.type !== "tool" || part.state.status !== "completed") return []

      const path = part.state.input.path
      const said = part.state.content.some((item) => item.type === "text" && item.text.includes(artifactID))

      return said && typeof path === "string" ? [path] : []
    })
    .at(-1)
}

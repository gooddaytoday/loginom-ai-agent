import type { SessionMessageInfo } from "@opencode/client/promise"
import { currentTodo, sessionTodos } from "@opencode/session-ui/todos"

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

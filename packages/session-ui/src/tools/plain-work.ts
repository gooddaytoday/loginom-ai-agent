import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import type { ToolRenderers } from "../context/data"
import { currentToolError, currentToolInput, currentToolMetadata } from "../message/current-tool-state"

/** The words for a call the host does not name: files read by OpenCode's own tools, or any other work. */
export type PlainKey =
  | "ui.timeline.plain.reading"
  | "ui.timeline.plain.read"
  | "ui.timeline.plain.working"
  | "ui.timeline.plain.worked"
  | "ui.timeline.plain.thinking"
  | "ui.timeline.plain.failed"

const reading = new Set(["read", "list", "glob", "grep"])

export function plainStep(
  tool: SessionMessageAssistantTool,
  running: boolean,
  activity: ToolRenderers["activity"],
  t: (key: PlainKey) => string,
): { text: string; minor?: true } {
  const named = activity?.({
    tool: tool.name,
    input: currentToolInput(tool),
    metadata: currentToolMetadata(tool),
    running,
  })

  if (named) return named

  if (reading.has(tool.name)) return { text: t(running ? "ui.timeline.plain.reading" : "ui.timeline.plain.read") }

  return { text: t(running ? "ui.timeline.plain.working" : "ui.timeline.plain.worked"), minor: true }
}

/**
 * A stretch of work in a person's words: one line that names it, and the steps behind it. No tool, thought count or
 * input of a call shows; a failed call keeps its text for whoever opens it.
 */
export function plainWork(
  parts: readonly ({ type: string } | SessionMessageAssistantTool)[],
  busy: boolean,
  activity: ToolRenderers["activity"],
  t: (key: PlainKey) => string,
) {
  const tools = parts.filter((part): part is SessionMessageAssistantTool => part.type === "tool")
  const steps = tools.map((tool) => {
    const error = currentToolError(tool)

    // A call that failed did not do the thing, so it is named as the attempt.
    return { tool, ...plainStep(tool, error !== undefined, activity, t), error }
  })
  const lines = steps.filter(
    (step, index) =>
      step.error !== undefined || steps[index - 1]?.error !== undefined || step.text !== steps[index - 1]?.text,
  )
  const last = tools.at(-1)

  const title = (() => {
    if (busy && last) return plainStep(last, true, activity, t).text

    const named =
      steps.findLast((step) => !step.minor && step.error === undefined) ??
      steps.findLast((step) => step.error === undefined) ??
      steps.at(-1)

    if (named) return named.text

    if (parts.some((part) => part.type === "reasoning")) {
      if (busy) return t("ui.timeline.plain.thinking")

      if (parts.every((part) => part.type === "reasoning")) return
    }

    return t(busy ? "ui.timeline.plain.working" : "ui.timeline.plain.worked")
  })()

  return { title, lines }
}

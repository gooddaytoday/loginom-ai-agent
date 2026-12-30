import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import type { ToolRenderers, ToolSeparation } from "../context/data"
import { currentToolError, currentToolInput, currentToolMetadata } from "../message/current-tool-state"

/** The words for a call the host does not name: files read by OpenCode's own tools, or any other work. */
export type PlainKey =
  | "ui.timeline.plain.reading"
  | "ui.timeline.plain.read"
  | "ui.timeline.plain.working"
  | "ui.timeline.plain.worked"
  | "ui.timeline.plain.failed"

const reading = new Set(["read", "list", "glob", "grep"])

export function plainStep(
  tool: SessionMessageAssistantTool,
  running: boolean,
  activity: ToolRenderers["activity"],
  t: (key: PlainKey) => string,
): { text: string; minor?: true; vague?: true } {
  const named = activity?.({
    tool: tool.name,
    input: currentToolInput(tool),
    metadata: currentToolMetadata(tool),
    running,
  })

  if (named) return named

  if (reading.has(tool.name)) return { text: t(running ? "ui.timeline.plain.reading" : "ui.timeline.plain.read") }

  return { text: t(running ? "ui.timeline.plain.working" : "ui.timeline.plain.worked"), minor: true, vague: true }
}

/**
 * A finished stretch of work in a person's words: one line that names it, and the steps behind it. No tool, thought
 * count or input of a call shows; a call still under way is the live line's to say, and a failed one keeps its text for
 * whoever opens it, unless the host has nothing to say of that failure.
 */
export function plainWork(
  parts: readonly ({ type: string } | SessionMessageAssistantTool)[],
  activity: ToolRenderers["activity"],
  t: (key: PlainKey) => string,
  quiet?: ToolSeparation["quiet"],
) {
  const tools = parts.filter(
    (part): part is SessionMessageAssistantTool =>
      part.type === "tool" &&
      "state" in part &&
      part.state.status !== "running" &&
      part.state.status !== "streaming" &&
      !(part.state.status === "error" && quiet?.(part)),
  )
  const steps = tools.map((tool) => {
    const error = currentToolError(tool)

    // A call that failed did not do the thing, so it is named as the attempt.
    return { tool, ...plainStep(tool, error !== undefined, activity, t), error }
  })
  // "Worked on the task" tells nothing, so it never stands as a step unless it failed.
  const told = steps.filter((step) => !step.vague || step.error !== undefined)
  const lines = told.filter(
    (step, index) =>
      step.error !== undefined || told[index - 1]?.error !== undefined || step.text !== told[index - 1]?.text,
  )
  const named =
    told.findLast((step) => !step.minor && step.error === undefined) ??
    told.findLast((step) => step.error === undefined) ??
    told.at(-1)
  const title = named?.text

  return { title, lines }
}

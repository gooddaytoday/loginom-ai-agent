import { facts, settlement } from "@loginom-ai-agent/loginom-agent/step-attempts"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { Predicate } from "effect"

// Failures the person has to act on or check, whatever the agent does next.
const personal = new Set(["LOGINOM_CALL_UNCERTAIN", "LOGINOM_ACCEPTED_FILE_CHANGED"])

const editedByHand = (step: unknown) => Predicate.isObject(step) && step.manualEditObserved === true

/** What identifies a failed call in the timeline: its receipt, which display edits keep, or else its metadata. */
export function callKey(metadata: Readonly<Record<string, unknown>>) {
  return Predicate.isObject(metadata.loginom) ? metadata.loginom : metadata
}

/**
 * Failed Loginom calls the agent gets past on its own: in the run still going ("now") or in one that ended well
 * ("done"). A step with an effect still to check is among them only once a later receipt settles it.
 */
export function retriedCalls(messages: readonly SessionMessageInfo[]) {
  const retried = new Map<object, "now" | "done">()
  let calls: SessionMessageAssistantTool[] = []

  const close = (kind: "now" | "done") => {
    calls.forEach((call, index) => {
      if (call.state.status !== "error" || !call.name.startsWith("loginom_")) return
      const metadata = call.state.metadata

      if (!metadata || metadata.permissionDenied === true) return

      if (Predicate.isString(metadata.loginomHostError) && personal.has(metadata.loginomHostError)) return
      const value = facts(call)

      // The notice about the person's own edits stays with its step.
      const receipt = metadata.loginom

      if (Predicate.isObject(receipt) && (receipt.manualEdits !== undefined || editedByHand(receipt.step))) return
      const unsure =
        value?.step?.outcome === "check_required" &&
        !calls.slice(index + 1).some((later) => {
          const settled = settlement(later)

          return (
            !!settled && (settled.operation === value.operationId || (!!value.node && settled.node === value.node.guid))
          )
        })

      if (!unsure) retried.set(callKey(metadata), kind)
    })
    calls = []
  }

  for (const message of messages) {
    if (message.type === "assistant")
      calls.push(...message.content.filter((part): part is SessionMessageAssistantTool => part.type === "tool"))

    if (message.type !== "idle") continue

    if (message.outcome === "succeeded") close("done")
    else calls = []
  }

  close("now")

  return retried
}

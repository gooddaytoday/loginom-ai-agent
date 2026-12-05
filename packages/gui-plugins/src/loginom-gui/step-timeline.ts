import { legacyCopyCheck } from "@loginom-ai-agent/loginom-agent/step-attempts"
import type { JsonValue } from "@opencode/client/promise"
import type { ToolRenderer } from "@opencode/plugin/gui/builtin"
import { Option, Predicate } from "effect"
import { completedUpload, decodeFacts } from "./step-phrase"

export const projectSteps: NonNullable<ToolRenderer["project"]> = (calls) => {
  const transfers = new Set<string>()
  const edits = new Map<string, Record<string, JsonValue> | null>()

  for (const { key, call } of calls) {
    if (call.state.status !== "completed" && call.state.status !== "error") continue

    const metadata = call.state.metadata
    const receipt = Option.getOrUndefined(decodeFacts(metadata?.loginom))
    const copyCheck = receipt?.step ? undefined : legacyCopyCheck(call)

    if (copyCheck) {
      const previous = metadata?.loginom
      const fields = Predicate.isObject(previous) && !Array.isArray(previous) ? previous : {}

      edits.set(key, { loginom: { ...fields, ...copyCheck } })
      continue
    }

    const upload = completedUpload(receipt)

    if (!upload) continue

    const transfer = upload.runtimeId
      ? JSON.stringify([upload.runtimeId, upload.operationId])
      : JSON.stringify([metadata?.generation, upload.operationId, upload.destination])

    if (!transfers.has(transfer)) {
      transfers.add(transfer)
      continue
    }

    const uploadOnly = receipt?.kind === "upload" && upload.issue !== "open_unconfirmed" &&
      (call.state.status === "completed" ||
        (call.state.error.type !== "aborted" && upload.issue === "response_budget"))

    edits.set(key, uploadOnly ? null : { loginomUploadRepeated: true })
  }

  return edits
}

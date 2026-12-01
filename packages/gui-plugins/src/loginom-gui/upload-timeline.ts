import type { JsonValue } from "@opencode/client/promise"
import type { ToolRenderer } from "@opencode/plugin/gui/builtin"
import { Option } from "effect"
import { completedUpload, decodeFacts } from "./step-phrase"

export const projectUploadSteps: NonNullable<ToolRenderer["project"]> = (calls) => {
  const transfers = new Set<string>()
  const edits = new Map<string, Record<string, JsonValue> | null>()
  for (const { key, call } of calls) {
    if (call.state.status !== "completed" && call.state.status !== "error") continue

    const metadata = call.state.metadata
    const receipt = Option.getOrUndefined(decodeFacts(metadata?.loginom))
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

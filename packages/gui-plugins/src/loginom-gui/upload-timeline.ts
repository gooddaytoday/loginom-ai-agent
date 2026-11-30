import type { SessionMessageInfo } from "@opencode/client/promise"
import { Option } from "effect"
import { completedUpload, decodeFacts } from "./step-phrase"

/** Projects one upload line per transfer while retaining any companion results or failures. */
export function projectUploadSteps(messages: SessionMessageInfo[]) {
  const transfers = new Set<string>()
  return messages.map((message): SessionMessageInfo => {
    if (message.type !== "assistant") return message

    const content = message.content.flatMap((part): typeof message.content => {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) return [part]

      const state = part.state
      if (state.status !== "completed" && state.status !== "error") return [part]

      const metadata = state.metadata
      const facts = Option.getOrUndefined(decodeFacts(metadata?.loginom))
      const upload = completedUpload(facts)
      if (!upload) return [part]

      const key = JSON.stringify([metadata?.generation, upload.operationId])
      if (!transfers.has(key)) {
        transfers.add(key)
        return [part]
      }

      if (facts?.kind === "upload" && (state.status === "completed" || upload.issue === "response_budget"))
        return []

      // Keep the companion result and its metadata. Only this view suppresses the repeated upload line.
      return [{ ...part, state: { ...state, metadata: { ...metadata, loginomUploadRepeated: true } } }]
    })

    return content.length === message.content.length && content.every((part, index) => part === message.content[index])
      ? message
      : { ...message, content }
  })
}

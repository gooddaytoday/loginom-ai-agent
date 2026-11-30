import type { PackageActionReply } from "@loginom-ai-agent/loginom-agent/package-state-contract"

export type CloseDecision = "save" | "discard"

export type CloseState =
  | { readonly kind: "confirming" }
  | { readonly kind: "approved"; readonly decision: CloseDecision }
  | { readonly kind: "cancelled" }

export type CloseEvent = { readonly type: "choose"; readonly decision: CloseDecision } | { readonly type: "cancel" }

export function transitionClose(state: CloseState, event: CloseEvent): CloseState {
  if (state.kind !== "confirming") return state

  return event.type === "choose" ? { kind: "approved", decision: event.decision } : { kind: "cancelled" }
}

export function acceptsCloseReply(
  reply: typeof PackageActionReply.Type | undefined,
  decision: CloseDecision | "clean",
  path: string | null,
) {
  if (reply?.status !== "closed") return false

  if (decision !== "save") return true
  const receiptPath = reply.lastSave?.path

  return !!receiptPath && (path === null ? receiptPath.endsWith(".lgp") : receiptPath === path)
}

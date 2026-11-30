import type { PackageActionReply } from "@loginom-ai-agent/loginom-agent/package-state-contract"

export type CloseDecision = "save" | "discard"

export type CloseState =
  | { readonly kind: "confirming" }
  | { readonly kind: "pending"; readonly decision: CloseDecision }
  | { readonly kind: "cancelled" }
  | { readonly kind: "closed" }
  | { readonly kind: "failed"; readonly decision: CloseDecision }

export type CloseEvent =
  | { readonly type: "choose"; readonly decision: CloseDecision }
  | { readonly type: "cancel" }
  | { readonly type: "disposed" }
  | { readonly type: "completed"; readonly reply: typeof PackageActionReply.Type | undefined }

export function transitionClose(state: CloseState, event: CloseEvent, path: string | null): CloseState {
  if (state.kind !== "confirming" && state.kind !== "pending") return state

  if (event.type === "disposed") return { kind: "cancelled" }

  if (state.kind === "confirming") {
    if (event.type === "cancel") return { kind: "cancelled" }

    if (event.type === "choose") return { kind: "pending", decision: event.decision }

    return state
  }

  if (event.type !== "completed") return state
  const receiptPath = event.reply?.lastSave?.path
  const saved = receiptPath && (path === null ? receiptPath.endsWith(".lgp") : receiptPath === path)

  return event.reply?.status === "closed" && (state.decision === "discard" || saved)
    ? { kind: "closed" }
    : { kind: "failed", decision: state.decision }
}

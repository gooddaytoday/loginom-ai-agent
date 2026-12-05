import { artifactDeliveryRequestTimeout } from "../client/lib/artifact-delivery-timeout.mjs"

// Synchronous source/context reads include owned opening and cleanup. Cursor
// continuations carry no public budget; the reader retains its original deadline.
export function runtimeCallTimeout(name, args) {
  // Prepare owns up to 120 s in the browser (125 s transport), followed by a
  // separate 15 s geometry read. Let those bounded replies reach the owner;
  // this IPC allowance does not extend the browser's preparation deadline.
  if (name === "dock_prepare") return 155_000
  if (name === "dock_artifact_deliver" || name === "dock_artifact_delivery_resume") return artifactDeliveryRequestTimeout
  // Save preflight and apply each have up to 180 s plus 5 s at the browser
  // transport. Leave time after those calls for rebinding and saved-file readback.
  if (name === "dock_action_run"
    && (args?.action_key === "package.save_as" || args?.action_key === "package.save_checkpoint")) return 450_000
  // Recovery start waits for the original executor stop and finish composes
  // release-proof (up to 90 s) with result readers; both stay bounded here.
  if (name === "dock_browser_recovery") return 300_000
  if (name !== "dock_node_read" || !args || typeof args !== "object"
    || !["source", "context"].includes(args.kind)) return 105_000
  const budget = args.cursor !== undefined ? 1_800_000
    : Number.isSafeInteger(args.budget_ms) && args.budget_ms >= 1 && args.budget_ms <= 1_800_000
      ? args.budget_ms : args.kind === "context" ? 600_000 : 300_000
  return budget + 15_000
}

export const nodeOutputReadBudget = 12_000
export const nodeOutputCleanupAllowance = 3_000
export const nodeOutputCleanupProbeTimeout = 2_000
export const writeOutcomePrepareTimeout =
  nodeOutputReadBudget + nodeOutputCleanupAllowance + nodeOutputCleanupProbeTimeout + 8_000

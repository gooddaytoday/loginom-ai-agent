import { callActivity, completedUpload, decodeFacts, type ActivityCall, type ActivityCopy } from "@loginom-ai-agent/loginom-agent/activity"
import { Option } from "effect"
import { confirmedExport } from "./export-receipt"
import { hasGraphNotices } from "./graph-notices"
import { decodeNodeOutput } from "./node-output"

// Whether a finished call's row would have nothing but "a step was done" on it.
function nothingToShow(tool: string, metadata: ActivityCall["metadata"]) {
  if (metadata.isError === true || metadata.loginomWindowRestarted === true || metadata.loginomHostError !== undefined)
    return false

  const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))
  const output = decodeNodeOutput(metadata.loginom)

  return (
    (facts?.status === undefined || facts.status === "SUCCEEDED") &&
    !completedUpload(facts) &&
    !output?.ports.length &&
    !output?.reads.length &&
    !confirmedExport(tool, "completed", metadata) &&
    !hasGraphNotices(metadata.loginom)
  )
}

/** What a Loginom call does in the chat's words; `quiet` marks a finished call whose row would tell nothing. */
export function stepActivity(copy: ActivityCopy, call: ActivityCall): { text: string; minor?: true; quiet?: true } | undefined {
  const said = callActivity(copy, call)

  if (!said || call.tool === "read") return said

  const { confirmed, ...activity } = said

  // An answer that is only interim tells nothing whatever it was for.
  const silent =
    !call.running &&
    !confirmed &&
    (activity.minor || call.metadata.loginomPending === true) &&
    nothingToShow(call.tool, call.metadata)

  return silent ? { ...activity, quiet: true } : activity
}

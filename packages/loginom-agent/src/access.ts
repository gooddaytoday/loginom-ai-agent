// Loginom access grants and the tool policy (guarantee G1). The product plugin hides what a session's task may not use
// (`context`) and rejects what it calls anyway (`execute.before`); both ask `permits`.
import { connectionRequiredTool } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { HostTaskScope } from "@loginom-ai-agent/loginom-host/task-scope"
import { packageFindTool, packageInspectTool, packageReviewReportTool } from "./package-review-contract"

export type Profile = HostTaskScope.Profile

// Loginom tools that read local help or diagnose the connection stay available without a grant (0.4 LOGINOM_LOCAL_TOOLS).
export const local: ReadonlySet<string> = new Set(
  ["find", "search", "read", "grep", "glob", "list", "tree", "dock_diagnostics"].map((name) => `loginom_${name}`),
)
// A dashboard session edits its sources and publishes them, nothing else: no Loginom, no MCP, no terminal or subagents
// (0.4 `DASHBOARD_BUILTINS`). The dashboard tools are named one by one: an MCP tool is `<server>_<tool>`, so a server
// named `dashboard` would pass a prefix.
const dashboard = new Set([
  "read",
  "glob",
  "grep",
  "edit",
  "write",
  "patch",
  "skill",
  "dashboard_draft",
  "dashboard_publish",
  "dashboard_delete",
])
const dashboardTools = new Set(["dashboard_draft", "dashboard_publish", "dashboard_delete"])
const packageReviewTools = new Set<string>([packageFindTool, packageInspectTool, packageReviewReportTool])

/** Whether a session whose task holds `profile` may see and call `tool` (the model-facing name). */
export function permits(profile: Profile, tool: string) {
  if (profile === "loginom-dashboard") return dashboard.has(tool)
  if (tool === connectionRequiredTool) return true
  if (profile === "package-review")
    return packageReviewTools.has(tool) || local.has(tool) || tool === "todowrite" || tool === "skill" || tool === "question"
  if (tool === packageReviewReportTool) return false
  if (tool.startsWith("loginom_")) return HostTaskScope.isAutomationProfile(profile) || local.has(tool)
  if (dashboardTools.has(tool)) return false
  return !HostTaskScope.isAutomationProfile(profile) || tool !== "subagent"
}

/**
 * The automation skill an earlier task of the chat activated, as the request history shows it; a later review ends it.
 * Owner decision skill-grant-persist-new-client: the fallback hint for a chat without a kept grant.
 */
export function activatedSkill(messages: readonly { readonly role: string; readonly content: unknown }[]) {
  const ids = messages.flatMap((message) =>
    message.role === "assistant" && Array.isArray(message.content) ? message.content.flatMap(skillCall) : [],
  )
  const last = ids.findLast((id) => id === "package-review" || id === "loginom-automation" || id === "workflow-refactor")
  return last === "package-review" ? undefined : last
}

function skillCall(part: unknown) {
  if (typeof part !== "object" || part === null || !("type" in part) || part.type !== "tool-call") return []
  if (!("name" in part) || part.name !== "skill" || !("input" in part)) return []
  const input = part.input
  return typeof input === "object" && input !== null && "id" in input && typeof input.id === "string" ? [input.id] : []
}

/** A verified bundled skill can grant its task profile. A dashboard keeps its base profile. */
export function next(current: Profile, requested: unknown): Profile {
  if (requested !== "loginom-automation" && requested !== "package-review" && requested !== "workflow-refactor")
    return current
  return HostTaskScope.permits(current, requested) ? requested : current
}

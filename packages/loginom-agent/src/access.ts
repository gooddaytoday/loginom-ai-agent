// Loginom access grants and the tool policy (guarantee G1). The product plugin hides what a session's task may not use
// (`context`) and rejects what it calls anyway (`execute.before`); both ask `permits`.
import { connectionRequiredTool } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { HostTaskScope } from "@loginom-ai-agent/loginom-host/task-scope"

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

/** Whether a session whose task holds `profile` may see and call `tool` (the model-facing name). */
export function permits(profile: Profile, tool: string) {
  if (profile === "loginom-dashboard") return dashboard.has(tool)
  if (tool === connectionRequiredTool) return true
  if (tool.startsWith("loginom_")) return profile === "loginom-automation" || local.has(tool)
  if (dashboardTools.has(tool)) return false
  return profile !== "loginom-automation" || tool !== "subagent"
}

/** Only activation of the bundled automation skill can grant its profile. A dashboard keeps its base profile. */
export function next(current: Profile, requested: unknown): Profile {
  return requested === "loginom-automation" && HostTaskScope.permits(current, requested) ? requested : current
}

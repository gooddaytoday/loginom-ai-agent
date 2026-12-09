import { describe, expect, test } from "bun:test"
import { activatedSkill, next, permits, type Profile } from "../src/access"

// The tool policy of guarantee G1, ported from 0.4 `toolPolicy` (`a080f7725c:packages/opencode/test/product/tool-policy.test.ts`)
// with OpenCode 2 tool names. The dashboard profile (B2.9b) adds 0.4's two `loginom-dashboard` cases there and the two of
// `test/session/task-scope.test.ts` about its base, whose transitions are `next` here; the base itself is the Location's
// folder (`server/test/loginom-access.test.ts`).
const local = ["find", "search", "read", "grep", "glob", "list", "tree", "dock_diagnostics"].map(
  (name) => `loginom_${name}`,
)
const mutating = ["loginom_dock_prepare", "loginom_dock_run", "loginom_browser_click", "loginom_file_admit"]
const profiles: Profile[] = ["default", "loginom-automation"]
const dashboard = ["read", "glob", "grep", "edit", "write", "patch", "skill"]
const dashboardTools = ["dashboard_draft", "dashboard_publish", "dashboard_delete"]

describe("tool policy", () => {
  test("loginom-automation cannot start subagents", () => {
    expect(permits("loginom-automation", "subagent")).toBe(false)
    expect(permits("default", "subagent")).toBe(true)
    for (const tool of ["shell", "execute", "edit", "write", "patch"])
      expect(permits("loginom-automation", tool)).toBe(true)
  })

  test("only automation reaches the mutating Loginom tools", () => {
    for (const tool of local) for (const profile of profiles) expect(permits(profile, tool)).toBe(true)
    for (const tool of mutating) {
      expect(permits("default", tool)).toBe(false)
      expect(permits("loginom-automation", tool)).toBe(true)
    }
  })

  test("loginom-dashboard exposes only its built-in tools without MCP or Loginom", () => {
    for (const tool of [...dashboard, ...dashboardTools]) expect(permits("loginom-dashboard", tool)).toBe(true)
    for (const tool of [
      "shell",
      "subagent",
      "webfetch",
      "websearch",
      "todowrite",
      "question",
      "execute",
      "opencode_schedule_create",
      // Local Loginom help too, unlike every other profile.
      ...local,
      ...mutating,
      // An MCP tool is `<server>_<tool>`: a server named `dashboard` or `read` takes no dashboard tool's place.
      "dashboard_lookup",
      "read_file",
    ])
      expect(permits("loginom-dashboard", tool)).toBe(false)
  })

  test("dashboard built-ins stay unavailable in ordinary and other product profiles", () => {
    for (const profile of profiles) for (const tool of dashboardTools) expect(permits(profile, tool)).toBe(false)
  })

  test("a conversation skill draft follows the task's tool profile", () => {
    expect(permits("default", "own_skill_draft")).toBe(true)
    expect(permits("loginom-automation", "own_skill_draft")).toBe(true)
    expect(permits("loginom-dashboard", "own_skill_draft")).toBe(false)
  })
})

describe("grant transitions", () => {
  test("a bundled product skill grants its profile; other skills grant nothing", () => {
    expect(next("default", "loginom-automation")).toBe("loginom-automation")
    for (const id of ["hub.loginom-automation", "community", undefined, 1, "default", "loginom-dashboard"])
      expect(next("default", id)).toBe("default")
  })

  test("removed skills do not change task access, including old wizard receipts", () => {
    for (const profile of profiles)
      for (const id of ["package_docs", "package-docs", "package-linter", "package-check"])
        expect(next(profile, id)).toBe(profile)
  })

  test("a task in a dashboard session keeps its base: a skill or a later request never changes it", () => {
    for (const id of ["loginom-automation", "loginom-dashboard", "default", undefined])
      expect(next("loginom-dashboard", id)).toBe("loginom-dashboard")
  })

  test("nothing grants the dashboard profile: its skill ID grants nothing in any other profile", () => {
    for (const profile of profiles) expect(next(profile, "loginom-dashboard")).toBe(profile)
  })
})

// Owner decision skill-grant-persist-new-client: the fallback hint finds the automation skill an earlier task activated.
describe("activated automation skill in the request history", () => {
  const call = (id: string) => ({ role: "assistant", content: [{ type: "tool-call", id: "c" + id, name: "skill", input: { id } }] })
  test("returns the latest automation skill the agent activated", () => {
    expect(activatedSkill([call("loginom-automation"), { role: "user", content: [] }, call("workflow-refactor")])).toBe(
      "workflow-refactor",
    )
  })
  test("ignores reviews, Hub skills, other tools and an empty history", () => {
    expect(activatedSkill([call("package-review"), call("hub.loginom-automation")])).toBeUndefined()
    expect(activatedSkill([{ role: "assistant", content: [{ type: "tool-call", id: "x", name: "read", input: { id: "workflow-refactor" } }] }])).toBeUndefined()
    expect(activatedSkill([])).toBeUndefined()
  })
  test("a later review hides an earlier automation skill", () => {
    expect(activatedSkill([call("workflow-refactor"), call("package-review")])).toBeUndefined()
  })
})

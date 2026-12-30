import { expect, test } from "bun:test"
import { executorTools } from "../../loginom-runtime/client/lib/executor.mjs"
import { deliveryApiTools, nodeApiTools } from "../../loginom-runtime/client/lib/node-api.mjs"
import { workspaceObserveTool } from "../../loginom-runtime/client/lib/workspace.mjs"
import { packageFindTool, packageInspectTool } from "../src/package-review-contract"
import { readPlan } from "../src/plan-contract"
import { planDone, planningCall, planningStarted, planToKeep } from "../src/planning"

// The runtime itself says which of its operations only read. Reading an output (`dock_node_read`) depends on the input.
test("planning offers the operations of the Loginom runtime that only read, and no other", () => {
  const catalog = [...executorTools, ...nodeApiTools, ...deliveryApiTools, workspaceObserveTool].filter(
    (tool) => tool.name !== "dock_node_read",
  )
  expect(catalog.length).toBeGreaterThan(12)
  expect(catalog.filter((tool) => planningCall(`loginom_${tool.name}`)).map((tool) => tool.name).toSorted()).toEqual(
    catalog.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name).toSorted(),
  )
})

test.each<[string, unknown, boolean]>([
  ["loginom_dock_node_read", { execution: "existing" }, true],
  ["loginom_dock_node_read", { execution: "execute" }, false],
  ["loginom_dock_node_read", null, true],
  ["loginom_dock_prepare", { intent: "existing_workflow" }, true],
  ["loginom_dock_prepare", { intent: "open_package", package_path: "/user/a.lgp" }, false],
  ["loginom_dock_prepare", { intent: "existing_workflow", copy_for_edit: true }, false],
  ["loginom_dock_prepare", null, false],
  [packageInspectTool, { path: "/user/a.lgp" }, true],
  // It puts the file into the person's folder.
  [packageInspectTool, { local_package_path: "/files/a.lgp" }, false],
  [packageFindTool, { name: "a" }, true],
  ["loginom_file_sample", {}, false],
  ["dashboard_publish", {}, false],
  ["dashboard_draft", {}, false],
  ["write", { path: "plan.md" }, false],
  ["company_mcp_lookup", {}, false],
  ["toString", {}, false],
])("planning may call %s with %j: %p", (tool, input, allowed) => {
  expect(planningCall(tool, input)).toBe(allowed)
})

test("the plan to keep is the last answer in its form, or the last answer while none has it", () => {
  const answer = (agent: string, ...texts: string[]) => ({
    type: "assistant",
    agent,
    content: [{ type: "reasoning", text: "думаю" }, ...texts.map((text) => ({ type: "text", text }))],
  })
  const plan = "## План: продажи\n### Шаги\n1. Импорт"
  const words = "Импортируем файл и отберём строки."
  expect(planToKeep(undefined, [{ type: "user" }, answer("plan", "Читаю файл."), answer("plan", plan)])).toBe(plan)
  expect(planToKeep(undefined, [answer("plan", plan), answer("plan", "Жду решения.")])).toBe(plan)
  expect(planToKeep(undefined, [answer("plan", words), answer("plan")])).toBe(words)
  expect(planToKeep(words, [answer("plan", plan)])).toBe(plan)
  expect(planToKeep(plan, [answer("plan", words)])).toBe(plan)
  expect(planToKeep(undefined, [answer("build", plan)])).toBeUndefined()
})

test("a plan is done when its to-do list has steps and none is left", () => {
  const todos = (...statuses: string[]) => ({ todos: statuses.map((status) => ({ content: "Импорт", status })) })
  expect(planDone(todos("completed", "cancelled"))).toBe(true)
  expect(planDone(todos("completed", "in_progress"))).toBe(false)
  expect(planDone(todos())).toBe(false)
  expect(planDone(null)).toBe(false)
})

test("the example in the instructions is a plan by the contract of clients", () => {
  expect(readPlan(planningStarted.replace(/^ {4}/gm, ""))?.steps.length).toBeGreaterThan(1)
})

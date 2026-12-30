import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { expect, test } from "@playwright/test"
import {
  defineVisualRegions,
  reportVisualStability,
  startVisualProbe,
  stopVisualProbe,
  visualPlan,
} from "../utils/visual-stability"
import {
  assistantMessage,
  completedAssistantInfo,
  messageUpdated,
  directory,
  partUpdated,
  session,
  sessionID,
  renderedPartID,
  setupTimeline,
  status,
  textPart,
  toolPart,
  userMessage,
} from "../utils/timeline"

test.describe("timeline tool state stability", () => {
  test("moves lightweight tools through streaming, running, and completed without replacing rows", async ({
    page,
  }, testInfo) => {
    const ids = ["webfetch", "websearch", "subagent", "skill", "custom"] as const

    const inputs = {
      webfetch: { url: "https://example.com/docs" },
      websearch: { query: "timeline stability" },
      subagent: { description: "Inspect timeline", agent: "explore", prompt: "Inspect the timeline." },
      skill: { name: "stability" },
      custom: { target: "timeline", depth: 2 },
    }

    const names = {
      webfetch: "webfetch",
      websearch: "websearch",
      subagent: "subagent",
      skill: "skill",
      custom: "mcp_probe",
    }

    const questionID = "prt_state_question"
    const todoID = "prt_state_todo"

    const todos = toolPart(todoID, "todowrite", "streaming", { todos: [{ content: "Hidden", status: "pending" }] })
    const following = textPart("prt_state_following", "Following lightweight tools")
    const initial = [
      ...ids.map((id) => toolPart(`prt_state_${id}`, names[id], "streaming", inputs[id])),
      toolPart(questionID, "question", "streaming", questionInput()),
      todos,
      following,
    ]

    const childID = "ses_timeline_child"
    const user = userMessage()
    let assistant = assistantMessage(initial, { completed: false })

    const timeline = await setupTimeline(page, {
      messages: [user, assistant],
      pageMessages: () => ({ items: [user, assistant] }),
      sessions: [session(), session({ id: childID, parentID: sessionID, title: "Inspect timeline" })],
      settings: { timelineDetail: { ...timelinePresets[2].value, tools: { placement: "separate" } } },
      cpuRate: 4,
    })

    await timeline.send(status("busy"), 120)

    for (const id of ids) await timeline.waitForPart(`prt_state_${id}`)
    await expect(page.locator(`[data-timeline-part-id="${renderedPartID(questionID)}"]`)).toHaveCount(0)
    await expect(page.locator(`[data-timeline-part-id="${renderedPartID(todoID)}"]`)).toHaveCount(0)

    const regionIDs = [
      "prt_state_webfetch",
      "prt_state_websearch",
      "prt_state_subagent",
      "prt_state_skill",
      "prt_state_custom",
    ] as const

    const regions = defineVisualRegions({
      prt_state_webfetch: toolRegion(regionIDs[0]),
      prt_state_websearch: toolRegion(regionIDs[1]),
      prt_state_subagent: toolRegion(regionIDs[2]),
      prt_state_skill: toolRegion(regionIDs[3]),
      prt_state_custom: toolRegion(regionIDs[4]),
    })

    await startVisualProbe(page, regions)

    for (const [index, id] of ids.entries()) {
      await timeline.send(
        partUpdated(toolPart(`prt_state_${id}`, names[id], "running", inputs[id])),
        [80, 240, 100, 360, 140][index],
      )
    }

    const metadata: Partial<Record<(typeof ids)[number], { sessionID: string } | { provider: string }>> = {
      subagent: { sessionID: childID },
      websearch: { provider: "exa" },
    }

    const result = (key: (typeof ids)[number]) =>
      toolPart(`prt_state_${key}`, names[key], "completed", inputs[key], {
        metadata: metadata[key],
        output: key === "websearch" ? "Result https://example.com/result" : "Completed",
      })
    for (const [key, delay] of [
      ["skill", 110],
      ["webfetch", 70],
      ["custom", 280],
      ["subagent", 130],
      ["websearch", 420],
    ] as const) {
      await timeline.send(partUpdated(result(key)), delay)
    }

    const question = toolPart(questionID, "question", "completed", questionInput(), {
      metadata: { answers: [["Keep it stable"]] },
    })
    await timeline.send(partUpdated(question))
    await timeline.waitForPart(questionID)
    assistant = assistantMessage([...ids.map(result), question, todos, following])
    await timeline.send(messageUpdated(completedAssistantInfo(assistant)))
    await timeline.send(status("idle"))
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible()
    const trace = await stopVisualProbe<keyof typeof regions>(page)
    await reportVisualStability(
      testInfo,
      "lightweight-tools",
      trace,
      visualPlan(regions, [
        { type: "required", regions: regionIDs },
        { type: "unique", regions: regionIDs },
        { type: "stable", regions: regionIDs },
        { type: "opacity", regions: "all" },
        { type: "continuity", regions: "all" },
        { type: "motion", regions: "all", maxReversals: 4 },
        { type: "label-stability", regions: "all" },
      ]),
    )
    await expect(page.locator(`[data-timeline-part-id="${renderedPartID(questionID)}"]`)).toContainText(
      "Keep it stable",
    )
    await expect(page.locator(`[data-timeline-part-id="${renderedPartID(todoID)}"]`)).toHaveCount(0)
    await expect(
      page.locator(`a[href$="/session/${childID}"]`, { has: page.locator('[data-component="task-tool-card"]') }),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: /Exa Web Search/ })).toBeVisible()
  })

  test("keeps an expanded mixed context group stable through staggered completion and error", async ({
    page,
  }, testInfo) => {
    const ids = ["prt_ctx_01_read", "prt_ctx_02_glob", "prt_ctx_03_grep", "prt_ctx_04_list"]
    const tools = ["read", "glob", "grep", "list"]

    const inputs = [
      { path: "src/a.ts", offset: 0, limit: 120 },
      { path: directory, pattern: "**/*.ts" },
      { path: directory, pattern: "stability", include: "*.ts" },
      { path: "src" },
    ]

    const context = ids.map((id, index) => toolPart(id, tools[index]!, "streaming", inputs[index]!))

    const timeline = await setupTimeline(page, {
      messages: [
        userMessage(),
        assistantMessage([...context, textPart("prt_ctx_following", "Following context")], { completed: false }),
      ],
      cpuRate: 4,
    })

    await timeline.send(status("busy"), 100)
    const groupSelector = `[data-timeline-part-ids="${ids.join(",")}"]`
    const group = page.locator(groupSelector)
    const trigger = group.locator(':scope > [data-component="collapsible"] > [data-slot="collapsible-trigger"]')
    await expect(group).toBeVisible()
    await trigger.click()
    await expect(trigger).toHaveAttribute("aria-expanded", "true")

    const regions = defineVisualRegions({
      status: { selector: `${groupSelector} [data-component="context-tool-group-trigger"]` },
      context: { selector: groupSelector, closest: '[data-timeline-row="AssistantPart"]' },
      following: {
        selector: `[data-timeline-part-id="${renderedPartID("prt_ctx_following")}"]`,
        closest: '[data-timeline-row="AssistantPart"]',
      },
    })

    await startVisualProbe(page, regions)

    for (const [index, delay] of [90, 260, 70, 380].entries()) {
      await timeline.send(partUpdated(toolPart(ids[index]!, tools[index]!, "running", inputs[index]!)), delay)
    }

    await timeline.send(partUpdated(toolPart(ids[1]!, tools[1]!, "completed", inputs[1]!)), 130)
    await timeline.send(partUpdated(toolPart(ids[3]!, tools[3]!, "completed", inputs[3]!)), 210)
    await timeline.send(
      partUpdated(toolPart(ids[0]!, tools[0]!, "error", inputs[0]!, { error: "Read interrupted" })),
      110,
    )
    await timeline.send(partUpdated(toolPart(ids[2]!, tools[2]!, "completed", inputs[2]!)), 250)
    await expect(page.locator(regions.status.selector)).toHaveAttribute("aria-label", "Used 4 Read, Glob, Grep, List")
    await timeline.send(status("idle"), 700)
    const trace = await stopVisualProbe<keyof typeof regions>(page)
    await reportVisualStability(
      testInfo,
      "mixed-context",
      trace,
      visualPlan(regions, [
        { type: "required", regions: ["context", "following"] },
        { type: "unique", regions: ["context"] },
        { type: "stable", regions: ["context"] },
        { type: "opacity", regions: "all" },
        { type: "continuity", regions: "all" },
        { type: "motion", regions: "all", maxReversals: 4 },
        { type: "label-stability", regions: "all" },
        { type: "flow", regions: ["context", "following"] },
      ]),
    )
    await expect(page.locator(regions.status.selector)).toHaveAttribute("aria-label", "Used 4 Read, Glob, Grep, List")
    await expect(trigger).toHaveAttribute("aria-expanded", "true")
    await expect(group.getByRole("button", { name: "Read a.ts Read interrupted", exact: true })).toBeVisible()
    await trigger.click()
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
    await timeline.send(partUpdated(textPart("prt_ctx_late_sibling", "Later sibling content")))
    await expect(page.getByText("Later sibling content", { exact: true })).toBeVisible()
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
    await trigger.click()
    await expect(trigger).toHaveAttribute("aria-expanded", "true")
  })
})

function questionInput() {
  return { questions: [{ header: "Stability", question: "Keep it stable?", options: [] }] }
}

function toolRegion(id: string) {
  return { selector: `[data-timeline-part-id="${renderedPartID(id)}"]`, closest: '[data-timeline-row="AssistantPart"]' }
}

import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { expect, test } from "bun:test"
import { emptyDiagramText, nodeMarks, savedPackage, stepTargets } from "./marks"

const first = "11111111-1111-4111-8111-111111111111"

const second = "22222222-2222-4222-8222-222222222222"

const owner = { document_id: "document", workflow_id: "workflow" }

type ToolMetadata = Extract<SessionMessageAssistantTool["state"], { status: "completed" }>["metadata"]

function step(id: string, loginom: NonNullable<ToolMetadata>[string]) {
  return call(id, { loginom })
}

function call(id: string, metadata: NonNullable<ToolMetadata>): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created: 1, completed: 2 },
    content: [
      {
        type: "tool",
        id: id + "-call",
        name: "loginom_node",
        time: { created: 1, ran: 1, completed: 2 },
        state: { status: "completed", input: {}, content: [{ type: "text", text: "Done" }], metadata },
      },
    ],
  }
}

const done = (kind: string, node_id: string) => ({
  v: 1,
  operationId: "operation",
  state: "settled",
  status: "SUCCEEDED",
  kind,
  stepNode: { ...owner, node_id },
})

const failed = (node_id: string) => ({
  v: 1,
  operationId: "operation",
  state: "settled",
  status: "FAILED",
  kind: "execute",
  error: {
    source: "loginom",
    code: "NODE_EXECUTION_FAILED",
    message: "Division by zero",
    attribution: "verified_node",
    node: { ...owner, node_id },
  },
})

test("a configured node is marked changed and a confirmed failure marks its node", () => {
  const marks = nodeMarks([step("msg_1", done("configure", first)), step("msg_2", failed(second))])

  expect([...marks]).toEqual([
    [first, "changed"],
    [second, "error"],
  ])
})

test("a later successful run answers the failure and reading or undone steps mark nothing", () => {
  const messages = [step("msg_1", failed(first)), step("msg_2", done("execute", first)), step("msg_3", done("read", second))]

  expect(nodeMarks(messages).size).toBe(0)
  expect(nodeMarks([step("msg_1", done("add", second))], "msg_1").size).toBe(0)
})

test("a diagram is looked up for every workflow a step names, not only for failed ones", () => {
  const targets = stepTargets([step("msg_1", done("configure", first)), step("msg_2", done("read", second))])

  expect([...targets.values()]).toEqual([{ node: { ...owner, node_id: second }, failed: false }])
})

const saved = (path: string) => ({
  v: 1,
  operationId: "operation",
  state: "settled",
  status: "SUCCEEDED",
  kind: "save",
  evidence: [{ kind: "saved", path }],
})

test("a finished conversation names the package it saved last, and an undone save names none", () => {
  const messages = [
    step("msg_1", saved("/analyst/Sales.lgp")),
    step("msg_2", { ...done("configure", first), agentCopy: { originalPath: "/analyst/Sales.lgp", path: "/analyst/Copy.lgp" } }),
  ]

  expect(savedPackage(messages)).toBe("/analyst/Copy.lgp")
  expect(savedPackage(messages, "msg_2")).toBe("/analyst/Sales.lgp")
  expect(savedPackage([step("msg_1", done("configure", first))])).toBeUndefined()
})

test("a diagram that cannot be shown never claims the first step is still ahead once steps are done", () => {
  expect(emptyDiagramText([], false)).toBe("schema.afterFirstStep")
  expect(emptyDiagramText([step("msg_1", done("configure", first))], false)).toBe("schema.whileOpen")
  expect(emptyDiagramText([step("msg_1", saved("/analyst/Sales.lgp"))], false)).toBe("schema.whileOpen")
  expect(emptyDiagramText([step("msg_1", done("configure", first))], true)).toBe("schemaLoading")
})

function review(changed: string, added: string): NonNullable<ToolMetadata>[string] {
  return {
    v: 1,
    sessionID: "session",
    turnID: "msg_2",
    packageName: "Sales.lgp",
    copyPath: "/analyst/Copy.lgp",
    originalPath: "/analyst/Sales.lgp",
    revision: "ab".repeat(32),
    edits: [
      { kind: "node_configured", guid: changed, label: "Join" },
      { kind: "node_added", node: { guid: added, label: "No city" } },
    ],
  }
}

test("once the copy is compared, the marks are the card's changes and not the turn's receipts", () => {
  const third = "33333333-3333-4333-8333-333333333333"
  const compared = call("msg_2", { loginomPackageChanges: review(first, second) })
  const before = [step("msg_1", done("configure", third))]

  expect([...nodeMarks([...before, compared])]).toEqual([
    [first, "changed"],
    [second, "added"],
  ])
  // A failure is still a failure, and a change made after the comparison is still a change.
  const later = nodeMarks([compared, step("msg_3", failed(first)), step("msg_4", done("configure", third))])
  expect(later.get(first)).toBe("error")
  expect(later.get(third)).toBe("changed")
})

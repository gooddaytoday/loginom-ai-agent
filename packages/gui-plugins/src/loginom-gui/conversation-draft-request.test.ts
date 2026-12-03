import { expect, test } from "bun:test"
import { acceptsConversationDraft, type ConversationDraftRequest } from "./catalog-machine"

test("only the result for the pending attempt in the current client and project may open the editor", () => {
  const client = {}
  const scope = { client, directory: "/project-a" }
  const attempt = { scope, controller: new AbortController() }
  const pending: ConversationDraftRequest = { kind: "pending", attempt }

  expect(acceptsConversationDraft(pending, attempt, scope)).toBe(true)
  expect(acceptsConversationDraft(pending, attempt, { ...scope, client: {} })).toBe(false)
  expect(acceptsConversationDraft(pending, attempt, { ...scope, directory: "/project-b" })).toBe(false)
  expect(acceptsConversationDraft({ kind: "idle" }, attempt, scope)).toBe(false)

  const newer = { scope, controller: new AbortController() }
  expect(acceptsConversationDraft({ kind: "pending", attempt: newer }, attempt, scope)).toBe(false)
  attempt.controller.abort()
  expect(acceptsConversationDraft(pending, attempt, scope)).toBe(false)
})

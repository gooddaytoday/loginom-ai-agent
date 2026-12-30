import { describe, expect, test } from "bun:test"
import { acceptsCloseReply, transitionClose, type CloseState } from "./machine"

const path = "/user/package.lgp"

const confirming: CloseState = { kind: "confirming" }

describe("closing a conversation", () => {
  test("cancel prevents a later selection from approving the close", () => {
    const cancelled = transitionClose(confirming, { type: "cancel" })
    expect(cancelled).toEqual({ kind: "cancelled" })
    expect(transitionClose(cancelled, { type: "choose", decision: "discard" })).toEqual(cancelled)
  })

  test("an approved selection cannot be changed by cleanup or a second click", () => {
    const approved = transitionClose(confirming, { type: "choose", decision: "save" })
    expect(approved).toEqual({ kind: "approved", decision: "save" })
    expect(transitionClose(approved, { type: "cancel" })).toEqual(approved)
    expect(transitionClose(approved, { type: "choose", decision: "discard" })).toEqual(approved)
  })

  test("failed, missing, or mismatched Save receipts keep the conversation open", () => {
    for (const reply of [
      undefined,
      { status: "blocked", lastSave: { path, confirmedAt: 1 } },
      { status: "closed" },
      { status: "closed", lastSave: { path: "/user/other.lgp", confirmedAt: 1 } },
    ] as const) {
      expect(acceptsCloseReply(reply, "save", path)).toBe(false)
    }
  })

  test("requires a confirmed close for every decision and a matching receipt for Save", () => {
    const receipt = { status: "closed", lastSave: { path, confirmedAt: 1 } } as const
    expect(acceptsCloseReply(receipt, "save", path)).toBe(true)
    expect(acceptsCloseReply(receipt, "save", null)).toBe(true)
    expect(acceptsCloseReply({ status: "closed" }, "discard", path)).toBe(true)
    expect(acceptsCloseReply({ status: "closed" }, "clean", path)).toBe(true)
    expect(acceptsCloseReply({ status: "blocked" }, "discard", path)).toBe(false)
  })
})

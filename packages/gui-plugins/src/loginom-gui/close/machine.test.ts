import { describe, expect, test } from "bun:test"
import { transitionClose, type CloseState } from "./machine"

const path = "/user/package.lgp"

const confirming: CloseState = { kind: "confirming" }

describe("closing a conversation", () => {
  test("can cancel until a decision starts an operation", () => {
    expect(transitionClose(confirming, { type: "cancel" }, path)).toEqual({ kind: "cancelled" })
    const pending = transitionClose(confirming, { type: "choose", decision: "save" }, path)
    expect(transitionClose(pending, { type: "cancel" }, path)).toEqual(pending)
    expect(transitionClose(pending, { type: "choose", decision: "discard" }, path)).toEqual(pending)
  })

  test("a failed, missing, or mismatched Save receipt keeps the conversation open", () => {
    const pending = transitionClose(confirming, { type: "choose", decision: "save" }, path)

    for (const reply of [
      undefined,
      { status: "blocked", lastSave: { path, confirmedAt: 1 } },
      { status: "closed" },
      { status: "closed", lastSave: { path: "/user/other.lgp", confirmedAt: 1 } },
    ] as const) {
      expect(transitionClose(pending, { type: "completed", reply }, path)).toEqual({ kind: "failed", decision: "save" })
    }
  })

  test("accepts Save As with a receipt for the chosen package and discard with confirmed close", () => {
    const saving = transitionClose(confirming, { type: "choose", decision: "save" }, null)
    const discarding = transitionClose(confirming, { type: "choose", decision: "discard" }, path)

    expect(
      transitionClose(
        saving,
        { type: "completed", reply: { status: "closed", lastSave: { path, confirmedAt: 1 } } },
        null,
      ),
    ).toEqual({ kind: "closed" })
    expect(transitionClose(discarding, { type: "completed", reply: { status: "closed" } }, path)).toEqual({
      kind: "closed",
    })
  })

  test("an owner that went away cannot close the conversation on a late response", () => {
    const pending = transitionClose(confirming, { type: "choose", decision: "discard" }, path)
    const disposed = transitionClose(pending, { type: "disposed" }, path)

    expect(transitionClose(disposed, { type: "completed", reply: { status: "closed" } }, path)).toEqual({
      kind: "cancelled",
    })
  })
})

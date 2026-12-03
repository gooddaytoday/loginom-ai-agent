import { expect, test } from "bun:test"
import { SessionMessage } from "@opencode/schema/session-message"
import { interruptionView, transition, type State } from "./turn-interruption-machine"

test("requires a fresh write verdict before each send and ignores completions from other attempts", () => {
  const initial: State = { kind: "ready" }
  const requestID = SessionMessage.ID.create()
  const first = transition(initial, { type: "start", attempt: "first", requestID })
  const retryID = SessionMessage.ID.create()
  expect(transition(first, { type: "start", attempt: "other", requestID: retryID })).toBe(first)
  expect(interruptionView(first)).toMatchObject({ enabled: false, checking: true })

  const blocked = transition(first, { type: "checked", attempt: "first", result: "blocked" })
  expect(interruptionView(blocked)).toMatchObject({ enabled: true, error: "check" })

  const second = transition(blocked, { type: "start", attempt: "second", requestID: retryID })
  expect(transition(second, { type: "checked", attempt: "first", result: "ready" })).toBe(second)
  const sending = transition(second, { type: "checked", attempt: "second", result: "ready" })
  const failed = transition(sending, { type: "sent", attempt: "second", ok: false })
  expect(interruptionView(failed)).toMatchObject({ enabled: true, error: "send" })

  const third = transition(failed, { type: "start", attempt: "third", requestID: retryID })
  expect(third).toMatchObject({ requestID })
  const ready = transition(third, { type: "checked", attempt: "third", result: "ready" })
  expect(interruptionView(transition(ready, { type: "sent", attempt: "third", ok: true })).enabled).toBe(false)
})

test("a cancelled check allows retry and a disposed view ignores the result", () => {
  const checking = transition(
    { kind: "ready" },
    { type: "start", attempt: "first", requestID: SessionMessage.ID.create() },
  )

  expect(interruptionView(transition(checking, { type: "checked", attempt: "first", result: "cancelled" }))).toEqual({
    enabled: true,
    checking: false,
    error: undefined,
  })

  const disposed = transition(checking, { type: "disposed" })
  expect(transition(disposed, { type: "checked", attempt: "first", result: "ready" })).toBe(disposed)
})

import { expect, test } from "bun:test"
import { hubConfirmationView, transitionHubConfirmation, type HubConfirmation } from "./hub-confirm-machine"

test("the confirmation blocks duplicate submissions and can retry a failed operation", () => {
  const attempt = Symbol()
  const retry = Symbol()
  const pending = transitionHubConfirmation({ type: "idle" }, { type: "confirm", attempt })
  expect(hubConfirmationView(pending)).toEqual({ canConfirm: false, failed: false })
  expect(transitionHubConfirmation(pending, { type: "confirm", attempt: retry })).toBe(pending)

  const failed = transitionHubConfirmation(pending, { type: "failed", attempt })
  expect(hubConfirmationView(failed)).toEqual({ canConfirm: true, failed: true })
  const retried = transitionHubConfirmation(failed, { type: "confirm", attempt: retry })
  expect(transitionHubConfirmation(retried, { type: "done", attempt })).toBe(retried)
  expect(transitionHubConfirmation(retried, { type: "done", attempt: retry })).toEqual({ type: "done" })
})

test("closing the confirmation ignores later outcomes", () => {
  const attempt = Symbol()
  const pending: HubConfirmation = { type: "pending", attempt }
  const disposed = transitionHubConfirmation(pending, { type: "dispose" })
  expect(transitionHubConfirmation(disposed, { type: "failed", attempt })).toBe(disposed)
  expect(transitionHubConfirmation(disposed, { type: "done", attempt })).toBe(disposed)
})

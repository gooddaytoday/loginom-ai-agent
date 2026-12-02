import { expect, test } from "bun:test"
import { Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { Schema } from "effect"
import {
  initialVerification,
  transitionVerification,
  verificationAttempt,
  verificationView,
  type State,
} from "./app-verified-machine"

const report = Schema.decodeUnknownSync(Report)({
  facts: [],
  notVerified: [
    {
      reason: "noSavedFileReadReceipt",
      status: "unconfirmed",
      call: { messageID: "assistant", toolCallID: "save" },
    },
  ],
})

test("retries a failed verification once and ignores results from the previous request", () => {
  let state: State = initialVerification

  expect(verificationAttempt(state)).toBe(1)
  expect(transitionVerification(state, { type: "retry" })).toBe(state)

  state = transitionVerification(state, { type: "failed", attempt: 1 })

  expect(verificationView(state)).toEqual({ failed: true, report: undefined })
  expect(verificationAttempt(state)).toBeUndefined()

  state = transitionVerification(state, { type: "retry" })

  expect(verificationAttempt(state)).toBe(2)
  expect(verificationView(state)).toEqual({ failed: false, report: undefined })
  expect(transitionVerification(state, { type: "retry" })).toBe(state)
  expect(transitionVerification(state, { type: "loaded", attempt: 1, report })).toBe(state)
  expect(transitionVerification(state, { type: "failed", attempt: 1 })).toBe(state)

  state = transitionVerification(state, { type: "loaded", attempt: 2, report })

  expect(verificationView(state)).toEqual({ failed: false, report })
  expect(verificationAttempt(state)).toBeUndefined()
  expect(transitionVerification(state, { type: "failed", attempt: 2 })).toBe(state)
})

test("closing the turn clears the request and ignores a late reply", () => {
  const state = transitionVerification(initialVerification, { type: "disposed" })

  expect(verificationAttempt(state)).toBeUndefined()
  expect(verificationView(state)).toEqual({ failed: false, report: undefined })
  expect(transitionVerification(state, { type: "loaded", attempt: 1, report })).toBe(state)
  expect(transitionVerification(state, { type: "retry" })).toBe(state)
})

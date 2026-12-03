import { expect, test } from "bun:test"
import { step, transition, type State } from "./machine"

const parameters: State = { kind: "parameters" }

test("stopping claims the current attempt and ignores a late reply during the next check", () => {
  const first = new AbortController()
  const second = new AbortController()
  const access = transition(parameters, { type: "next" })
  const running = transition(access, { type: "start", controller: first })
  const stopping = transition(running, { type: "stop" })

  expect(step(stopping)).toBe(2)
  expect(transition(stopping, { type: "stop" })).toBe(stopping)
  expect(transition(stopping, { type: "back" })).toBe(stopping)
  expect(transition(stopping, { type: "failed", attempt: first })).toBe(stopping)

  const stopped = transition(stopping, { type: "interrupted", attempt: first, confirmed: true })
  expect(stopped.kind).toBe("stopped")

  const back = transition(stopped, { type: "back" })
  const next = transition(transition(back, { type: "next" }), { type: "start", controller: second })
  expect(next.kind).toBe("running")
  expect(transition(next, { type: "interrupted", attempt: first, confirmed: true })).toBe(next)
  expect(transition(next, { type: "failed", attempt: first })).toBe(next)

  const disposed = transition(next, { type: "dispose" })
  expect(transition(disposed, { type: "failed", attempt: second })).toBe(disposed)
})

test("a failed check can retry and an unconfirmed interrupt has its own outcome", () => {
  const attempt = new AbortController()
  const access = transition(parameters, { type: "next" })
  const running = transition(access, { type: "start", controller: attempt })

  const failed = transition(running, { type: "failed", attempt })
  expect(failed.kind).toBe("failed")
  expect(transition(failed, { type: "back" }).kind).toBe("parameters")

  const stopping = transition(running, { type: "stop" })
  expect(transition(stopping, { type: "interrupted", attempt, confirmed: false }).kind).toBe("unconfirmed")
})

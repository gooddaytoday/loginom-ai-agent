import { expect, test } from "bun:test"
import { canReveal, transition, type RevealState } from "./export-card-machine"

test("claims one folder opening and ignores an earlier attempt's result", () => {
  const first = { path: "/exports/report.csv" }
  const retry = { path: first.path }
  const idle: RevealState = { type: "idle" }
  const opening = transition(idle, { type: "open", request: first })

  expect(canReveal(opening)).toBe(false)
  expect(transition(opening, { type: "open", request: retry })).toBe(opening)

  const released = transition(opening, { type: "settled", request: first })
  expect(canReveal(released)).toBe(true)

  const retried = transition(released, { type: "open", request: retry })
  expect(transition(retried, { type: "settled", request: first })).toBe(retried)
  expect(canReveal(transition(retried, { type: "settled", request: retry }))).toBe(true)
})

test("a disposed export card cannot open a folder or accept a result", () => {
  const request = { path: "/exports/report.csv" }
  const opening = transition({ type: "idle" }, { type: "open", request })
  const disposed = transition(opening, { type: "dispose" })

  expect(canReveal(disposed)).toBe(false)
  expect(transition(disposed, { type: "settled", request })).toBe(disposed)
  expect(transition(disposed, { type: "open", request })).toBe(disposed)
})

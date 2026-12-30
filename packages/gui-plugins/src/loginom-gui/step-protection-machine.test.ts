import { expect, test } from "bun:test"
import { transition } from "./step-protection-machine"

const session = "sales"

const busy = {
  version: 1,
  windowId: "85401f5f-cc15-4fd3-a2cb-5ad0d67d97c6",
  operationId: "setup",
  active: true,
} as const

test("live progress can finish an RPC-confirmed operation", () => {
  const current = transition(undefined, { session, type: "snapshot", busy })

  expect(transition(current, { session, type: "progress", busy: { ...busy, active: false } })).toBeUndefined()
})

test.each([
  { name: "another conversation", session: "orders", busy },
  { name: "another window", session, busy: { ...busy, windowId: "3416f058-50f8-49ba-8033-2d19d844c778" } },
  { name: "another operation in the same window", session, busy: { ...busy, operationId: "read" } },
])("live progress from $name cannot finish protected work", (other) => {
  const current = transition(undefined, { session, type: "progress", busy })

  expect(
    transition(current, { session: other.session, type: "progress", busy: { ...other.busy, active: false } }),
  ).toEqual(current)
})

test("a snapshot can clear protection when its session no longer has a window", () => {
  const current = transition(undefined, { session, type: "progress", busy })

  expect(transition(current, { session, type: "snapshot", busy: null })).toBeUndefined()
  expect(transition(current, { session: "orders", type: "snapshot", busy: null })).toEqual(current)
})

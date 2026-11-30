import { expect, test } from "bun:test"
import { observeProtection } from "./step-busy-state"

const session = "sales"
const busy = {
  version: 1,
  windowId: "85401f5f-cc15-4fd3-a2cb-5ad0d67d97c6",
  operationId: "setup",
  active: true,
} as const

test("live progress can finish an RPC-confirmed operation", () => {
  const current = observeProtection(undefined, { session, source: "rpc", busy })

  expect(observeProtection(current, { session, source: "progress", busy: { ...busy, active: false } })).toBeUndefined()
})

test.each([
  { name: "another conversation", session: "orders", busy },
  { name: "another window", session, busy: { ...busy, windowId: "3416f058-50f8-49ba-8033-2d19d844c778" } },
  { name: "another operation in the same window", session, busy: { ...busy, operationId: "read" } },
])("live progress from $name cannot finish protected work", (other) => {
  const current = observeProtection(undefined, { session, source: "progress", busy })

  expect(
    observeProtection(current, { session: other.session, source: "progress", busy: { ...other.busy, active: false } }),
  ).toEqual(current)
})

test("a snapshot can clear protection when its session no longer has a window", () => {
  const current = observeProtection(undefined, { session, source: "progress", busy })

  expect(observeProtection(current, { session, source: "rpc", busy: null })).toBeUndefined()
  expect(observeProtection(current, { session: "orders", source: "rpc", busy: null })).toEqual(current)
})

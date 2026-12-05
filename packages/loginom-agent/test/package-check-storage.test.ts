import { expect, test } from "bun:test"
import { checkKey, clearPackageCheck, improvementKey } from "../src/package-check"

test("deleting a conversation clears its check and every page of improvement bindings", async () => {
  const snapshot = checkKey("sales")
  const first = improvementKey("sales", "first")
  const second = improvementKey("sales", "second")
  const neighbor = improvementKey("sales-next", "first")
  const otherSnapshot = checkKey("sales-next")
  const records = new Map([
    [snapshot, true],
    [first, true],
    [second, true],
    [neighbor, true],
    [otherSnapshot, true],
  ])

  await clearPackageCheck({
    scan: async ({ prefix, after }) => {
      const remaining = [...records].filter(([key]) => key.startsWith(prefix) && (after === undefined || key > after)).sort()
      const [entry] = remaining.map(([key, value]) => ({ key, value }))
      return { entries: entry ? [entry] : [], next: remaining.length > 1 ? entry?.key : undefined }
    },
    remove: async (key) => { records.delete(key) },
  }, "sales")

  expect([...records.keys()]).toEqual([neighbor, otherSnapshot])
})

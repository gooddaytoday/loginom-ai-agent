import { expect, test } from "bun:test"
import { checkedImprovementGuidance, checkKey, clearPackageCheck, improvementKey, packageCheck } from "../src/package-check"

test("the checker separates supported fixes from optional advice and questions", () => {
  const tool = packageCheck({ storage: { get: async () => undefined } }, async () => undefined)

  expect(tool.description).toContain("Distinguish confirmed defects from optional advice and questions to verify.")
})

test("only the checked improvement turn receives the instructions to verify before copying", async () => {
  const binding = {
    path: "/fixture/sales.lgp",
    generation: 1,
    connection: "1".repeat(64),
    sha256: "2".repeat(64),
  }
  const records = new Map([[improvementKey("sales", "improve"), binding]])
  const storage = { get: async (key: string) => records.get(key) }
  const guidance = await checkedImprovementGuidance(storage, "sales", "improve")
  expect(guidance).toContain("Use the capabilities available in this session")
  expect(guidance).toContain("inspect the checked source without changing or executing it")
  expect(guidance).toContain("If none qualify, explain what still needs verification and finish without creating a copy")
  expect(await checkedImprovementGuidance(storage, "sales", "review")).toBeUndefined()
  expect(await checkedImprovementGuidance(storage, "other", "improve")).toBeUndefined()
  expect(await checkedImprovementGuidance({ get: async () => ({ path: binding.path }) }, "sales", "improve")).toBeUndefined()
})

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

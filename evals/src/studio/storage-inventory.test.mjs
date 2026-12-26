import { expect, test } from "bun:test"
import { completeStorageInventory } from "./storage-inventory.mjs"

test("requires a fresh, complete file store and includes entries outside the rendered rows", () => {
  const parent = "/example/attempt"
  const records = [
    { FileName: "..", FilePath: "/example", Type: 1 },
    { FileName: "sales.csv", FilePath: parent + "/sales.csv", Type: 0 },
    { FileName: "offscreen.csv", FilePath: parent + "/offscreen.csv", Type: 0 },
  ]
  const state = { loaded: true, loading: false, buffered: false, filtered: false, count: 3, total: 3, records }
  expect(completeStorageInventory(state, parent)).toEqual([
    { name: "sales.csv", type: 0 }, { name: "offscreen.csv", type: 0 },
  ])
  expect(completeStorageInventory({ ...state, records: [records[0]], count: 1 }, parent)).toBeNull()
  expect(completeStorageInventory({ ...state, records: [records[0]] }, parent)).toBeNull()
  expect(completeStorageInventory({ ...state, loaded: false }, parent)).toBeNull()
  expect(completeStorageInventory({ ...state, loading: true }, parent)).toBeNull()
  expect(completeStorageInventory({ ...state, filtered: true }, parent)).toBeNull()
  expect(completeStorageInventory(state, "/example/other-attempt")).toBeNull()
  expect(completeStorageInventory({ ...state, records: [records[0]], count: 1, total: 1 }, parent)).toEqual([])
})

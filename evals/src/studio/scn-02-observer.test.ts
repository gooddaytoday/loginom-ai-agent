import { expect, test } from "bun:test"
import { gzipSync } from "node:zlib"
import { readWindowObservation } from "./scn-02-observer"

test("reads only a complete observation from the private display for this attempt", () => {
  const snapshot = { baseline: null, graph: null, wizardOpened: false, nodeActivity: false }
  const payload = gzipSync(JSON.stringify(snapshot)).toString("base64")
  expect(readWindowObservation(`SCN02-own:${payload} - Chromium`, "own")).toEqual(snapshot)
  expect(readWindowObservation(`SCN02-own:${payload} - Chromium`, "other")).toBeNull()
  expect(readWindowObservation("SCN02-own:e30= - Chromium", "own")).toBeNull()
})

test("recovers both live graphs from a bounded window title", () => {
  const graph = {
    nodes: [{ id: "sort", label: "Сортировка", state: 0 }],
    links: [],
    ports: ["Сортировка;Output_Data-0"],
    nativePorts: Array.from({ length: 20 }, (_, i) => ({
      node: "sort",
      id: ("01234567-89ab-cdef-0123-" + String(i).padStart(12, "0")),
      tid: `Сортировка;Output_Data-${i}`,
    })),
  }
  const snapshot = { baseline: graph, graph, wizardOpened: false, nodeActivity: false }
  const json = JSON.stringify(snapshot)
  expect(Buffer.from(json).toString("base64").length).toBeGreaterThan(4096)
  const payload = gzipSync(json).toString("base64")
  expect(payload.length).toBeLessThan(2048)
  expect(readWindowObservation(`SCN02-own:${payload} - Chromium`, "own")).toEqual(snapshot)
})

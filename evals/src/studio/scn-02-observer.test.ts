import { expect, test } from "bun:test"
import { readWindowObservation } from "./scn-02-observer"

test("reads only a complete observation from the private display for this attempt", () => {
  const snapshot = { baseline: null, graph: null, wizardOpened: false, nodeActivity: false }
  const payload = Buffer.from(JSON.stringify(snapshot)).toString("base64")
  expect(readWindowObservation(`SCN02-own:${payload} - Chromium`, "own")).toEqual(snapshot)
  expect(readWindowObservation(`SCN02-own:${payload} - Chromium`, "other")).toBeNull()
  expect(readWindowObservation("SCN02-own:e30= - Chromium", "own")).toBeNull()
})

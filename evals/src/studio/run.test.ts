import { expect, test } from "bun:test"

const list = (...args: string[]) => Bun.spawnSync({
  cmd: [process.execPath, "run", "src/studio/run.ts", "--list", ...args],
  stdout: "pipe",
  stderr: "pipe",
})

test("selects the same storage pilot by ID and by area", () => {
  for (const args of [["--id", "FILES-01"], ["--area", "storage"]]) {
    const result = list(...args)
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout.toString())).toEqual([{ id: "FILES-01", area: "storage" }])
  }
  expect(list("--area", "unknown").exitCode).toBe(2)
  expect(list("--id", "FILES-01", "--area", "storage").exitCode).toBe(2)
})

test("selects the earlier canvas case by ID", () => {
  const result = list("--id", "SCN-02")
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout.toString())).toEqual([{ id: "SCN-02", area: "scenario-canvas" }])
  expect(list("--probe", "--area", "storage").exitCode).toBe(2)
})

test("selects SCN-03 alone by ID", () => {
  const target = { id: "SCN-03", area: "scenario-canvas" }
  expect(JSON.parse(list("--id", "SCN-03").stdout.toString())).toEqual([target])
})

test("selects the canvas cases by area and all registered Studio cases without a selector", () => {
  expect(JSON.parse(list("--area", "scenario-canvas").stdout.toString())).toEqual([
    { id: "SCN-02", area: "scenario-canvas" },
    { id: "SCN-03", area: "scenario-canvas" },
    { id: "SCN-05", area: "scenario-canvas" },
  ])
  expect(JSON.parse(list().stdout.toString()).map((entry: { id: string }) => entry.id)).toEqual([
    "FILES-01", "SCN-02", "SCN-03", "SCN-05",
  ])
})

test("selects just SCN-05 by ID", () => {
  const result = list("--id", "SCN-05")
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout.toString())).toEqual([{ id: "SCN-05", area: "scenario-canvas" }])
})

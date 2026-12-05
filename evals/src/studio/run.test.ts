import { expect, test } from "bun:test"

const list = (...args: string[]) => Bun.spawnSync({
  cmd: [process.execPath, "run", "src/studio/run.ts", "--list", ...args],
  stdout: "pipe",
  stderr: "pipe",
})

test("selects the same pilot by ID, by area and as part of the full suite", () => {
  for (const args of [["--id", "FILES-01"], ["--area", "storage"], []]) {
    const result = list(...args)
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout.toString())).toEqual([{ id: "FILES-01", area: "storage" }])
  }
  expect(list("--area", "unknown").exitCode).toBe(2)
  expect(list("--id", "FILES-01", "--area", "storage").exitCode).toBe(2)
})

test("selects the SCN-02 diagnostic explicitly by ID and area", () => {
  for (const args of [["--id", "SCN-02"], ["--area", "scenario-canvas"]]) {
    const result = list(...args)
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout.toString())).toEqual([{ id: "SCN-02", area: "scenario-canvas" }])
  }
  expect(list("--probe", "--area", "storage").exitCode).toBe(2)
})

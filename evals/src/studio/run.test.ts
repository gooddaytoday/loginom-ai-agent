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

import { expect, test } from "bun:test"
import { readModelReply } from "./agent"

test("reads a finished reply after an unresolved tool failure and rejects execution failures", () => {
  const events = [
    { type: "text", part: { text: "Working" } },
    { type: "tool_use", part: { tool: "loginom_dock_storage_source" } },
    { type: "text", part: { text: "The copy was not created." } },
    { type: "step_finish", part: { reason: "stop", tokens: { output: 18 } } },
  ]
  const output = (errorName: string) => [...events, { type: "error", error: { name: errorName } }]
    .map(event => JSON.stringify(event)).join("\n")
  expect(readModelReply(output("CLI_TOOL_FAILED"), 1)).toEqual({
    reply: "The copy was not created.",
    storageTools: ["loginom_dock_storage_source"],
    cliExitCode: 1,
    cliErrorCodes: ["CLI_TOOL_FAILED"],
  })
  expect(() => readModelReply(output("APIError"), 1)).toThrow("model")
  expect(() => readModelReply(output("CLI_TOOL_FAILED").replace('"reason":"stop"', '"reason":"tool-calls"'), 1))
    .toThrow("model")
})

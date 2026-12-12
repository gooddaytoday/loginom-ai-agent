import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { installedCli, readModelReply, sha256 } from "./agent"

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

test("admits only a clean installed binary at the pinned product SHA", async () => {
  const installation = await mkdtemp("/tmp/studio-installation-test-")
  try {
    const binary = path.join(installation, "bin", "loginom-ai-agent-cli")
    const contents = Buffer.from("synthetic installed binary")
    const sha = "a".repeat(40)
    await mkdir(path.dirname(binary))
    await writeFile(binary, contents, { mode: 0o700 })
    const writeManifest = (sourceDirty: boolean | undefined) => writeFile(path.join(installation, "cli-manifest.json"),
      JSON.stringify({
        metadata: { sourceCommit: sha, sourceDirty, version: "fixture" },
        files: [{ path: "bin/loginom-ai-agent-cli", sha256: sha256(contents) }],
      }))
    await writeManifest(false)
    expect(await installedCli(binary, sha)).toMatchObject({ version: "fixture", digest: sha256(contents) })
    for (const dirty of [true, undefined]) {
      await writeManifest(dirty)
      await expect(installedCli(binary, sha)).rejects.toThrow("clean")
    }
  } finally {
    await rm(installation, { recursive: true, force: true })
  }
})

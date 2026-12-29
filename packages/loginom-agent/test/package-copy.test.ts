import type { Plugin } from "@opencode/plugin"
import { SessionID } from "@opencode/schema/session-id"
import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ServiceHost } from "../src/host"
import { registerPackageCopy } from "../src/package-copy"

test("only the owner of a conversation compares its copy again, and a silent Host is a reason too", async () => {
  const data = await mkdtemp(join(tmpdir(), "loginom-compare-"))
  const [own, foreign] = [SessionID.make("ses_own"), SessionID.make("ses_foreign")]
  const copyPath = "/user/Sales — правка агента.lgp"
  const asked: unknown[] = []
  const answers: unknown[] = [{ kind: "unchanged" }, { kind: "skipped", reason: "other_connection" }, { kind: "another version" }]
  const methods: Record<string, (input: unknown, call: unknown) => Promise<unknown>> = {}
  const ctx = { rpc: { register: async (_: unknown, handlers: object) => Object.assign(methods, handlers) } }
  const call = { signal: new AbortController().signal, error: (type: string) => { throw Error(type) } }
  const compare = (sessionID: SessionID) => methods.compare?.({ sessionID, copyPath }, call)
  try {
    await registerPackageCopy(ctx as unknown as Plugin.Context, {
      owns: async (sessionID) => sessionID === own,
      // Comparing writes nothing, so a denied Save does not matter.
      save: async () => false,
    })
    expect(await compare(own)).toEqual({ kind: "skipped", reason: "failed" })
    await ServiceHost.start({
      data,
      connect: async () => ({
        port: { postMessage: () => {}, on: () => {}, start: () => {} },
        close: async () => {},
        request: async (method: string, input: unknown) => {
          asked.push([method, input])
          return answers.shift()
        },
      }),
    })
    await expect(compare(foreign)).rejects.toThrow("access_denied")
    expect(asked).toEqual([])
    expect(await compare(own)).toEqual({ kind: "unchanged" })
    expect(await compare(own)).toEqual({ kind: "skipped", reason: "other_connection" })
    expect(await compare(own)).toEqual({ kind: "skipped", reason: "failed" })
    expect(asked).toEqual(Array(3).fill(["package-copy.compare", { sessionID: own, copyPath }]))
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

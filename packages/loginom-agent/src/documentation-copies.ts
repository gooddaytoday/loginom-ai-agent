import { basename, extname, isAbsolute } from "node:path"
import { StoredPackage } from "@loginom-ai-agent/loginom-host/package-folder"
import type { Runner } from "@loginom-ai-agent/loginom-host/runner-rpc"
import type { Plugin } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Schema } from "effect"
import { discardDocumentation, downloadDocumentation, prepareDocumentation } from "./documentation-run"

const Copy = Schema.Struct({
  directory: Schema.String.check(Schema.makeFilter(isAbsolute)),
  filename: Schema.String.check(
    Schema.makeFilter((name) => basename(name) === name && extname(name).toLowerCase() === ".lgp"),
  ),
  source: Schema.optionalKey(StoredPackage),
})
const decode = Schema.decodeUnknownSync(Schema.Union([Copy, Schema.Literals(["kept", "discarded"])]))

type Operation =
  | { kind: "stage"; abort: AbortController; done: Promise<unknown> }
  | { kind: "finish"; keep: boolean; done: Promise<void> }

// Borrowed requests can outlive a location reload. Only work still in flight is shared across instances.
const active = new Map<string, Operation>()

function forget(key: string, done: Promise<unknown>) {
  if (active.get(key)?.done === done) active.delete(key)
}

function stage<A>(key: string, signal: AbortSignal, work: (signal: AbortSignal) => Promise<A>) {
  if (active.has(key)) throw Error("PACKAGE_DOCS_COPY_BUSY")
  const abort = new AbortController()
  const done = work(AbortSignal.any([signal, abort.signal])).finally(() => forget(key, done))
  active.set(key, { kind: "stage", abort, done })
  return done
}

export function documentationCopies(
  ctx: Plugin.Context,
  ownsSession: (sessionID: string, directory: string) => Promise<boolean>,
): Pick<RpcHandlers<typeof Runner>, "prepareDocumentation" | "downloadDocumentation" | "finishDocumentation"> {
  const keyFor = (runID: string) =>
    `documentation-copy:${JSON.stringify([ctx.location.directory, ctx.location.workspaceID ?? null, runID])}`

  async function load(key: string) {
    const stored = await ctx.storage.get(key)
    return stored === undefined ? undefined : decode(stored)
  }

  return {
    prepareDocumentation: (input, call) => {
      const key = keyFor(input.runID)
      return stage(key, call.signal, async (signal) => {
        if (await load(key)) throw Error("PACKAGE_DOCS_COPY_ALREADY_REGISTERED")
        const source = "loginom" in input ? input.loginom : undefined
        return prepareDocumentation("loginom" in input ? input.loginom : input.packagePath, {
          signal,
          reserve: (copy) => ctx.storage.set(key, source ? { ...copy, source } : copy),
        })
      })
    },
    downloadDocumentation: ({ runID, sessionID, language }, call) => {
      const key = keyFor(runID)
      return stage(key, call.signal, async (signal) => {
        const copy = await load(key)
        if (typeof copy !== "object" || !copy.source) throw Error("PACKAGE_DOCS_DOWNLOAD_NOT_AVAILABLE")
        const { source, ...prepared } = copy
        if (!(await ownsSession(sessionID, prepared.directory))) throw Error("LOGINOM_SCOPE_DENIED")
        await ctx.storage.set(key, prepared)
        await downloadDocumentation(ctx, source, { ...prepared, sessionID, language }, signal)
        return {}
      })
    },
    finishDocumentation: async ({ runID, keep }) => {
      const key = keyFor(runID)
      const current = active.get(key)
      if (current?.kind === "finish") {
        if (current.keep !== keep) throw Error("PACKAGE_DOCS_COPY_BUSY")
        await current.done
        return {}
      }

      const done = (async () => {
        if (!keep) current?.abort.abort()
        await current?.done.catch(() => undefined)
        const copy = await load(key)
        const result = keep ? "kept" : "discarded"
        if (copy === result) return
        if (typeof copy === "string") throw Error("PACKAGE_DOCS_COPY_ALREADY_FINISHED")
        if (copy && !keep) await discardDocumentation(copy)
        await ctx.storage.set(key, result)
      })().finally(() => forget(key, done))
      active.set(key, { kind: "finish", keep, done })
      await done
      return {}
    },
  }
}

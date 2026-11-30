import type { OpenCode } from "@opencode/client"
import { randomUUID } from "node:crypto"
import { Schema } from "effect"

const Inventory = Schema.Array(
  Schema.Struct({
    sessionID: Schema.String,
    directory: Schema.NullOr(Schema.String),
    state: Schema.NullOr(
      Schema.Struct({
        open: Schema.Boolean,
        path: Schema.NullOr(Schema.String),
        modified: Schema.NullOr(Schema.Boolean),
        targetId: Schema.NullOr(Schema.String),
      }),
    ),
  }),
)

const SaveReply = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["clean", "not_attempted", "needs_destination", "blocked", "unknown"]) }),
  Schema.Struct({
    status: Schema.Literal("saved"),
    lastSave: Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int }),
  }),
])

type Decision = "save" | "discard" | "cancel"
const ClosedReply = Schema.Struct({ status: Schema.Literal("closed") })

export async function confirmPackageQuit(input: {
  rpc: Pick<ReturnType<typeof OpenCode.make>["rpc"], "call">
  ask: (kind: "unsaved" | "unknown", choices: readonly Decision[]) => Promise<Decision>
  failed: (key: "saveFailed" | "saveUnknown" | "discardFailed" | "changed") => Promise<void>
}) {
  const rpcID = "loginom.package-state"

  const read = () =>
    input.rpc
      .call({ rpcID, method: "active", input: {} }, { signal: AbortSignal.timeout(6000) })
      .then(({ output }) =>
        Schema.decodeUnknownSync(Inventory)(output).filter(
          ({ state }) => state?.open !== false && state?.modified !== false,
        ),
      )
      .catch(() => null)

  const seal = async () => {
    const target = { rpcID, input: { attempt: randomUUID() } }
    const confirmed = await input.rpc.call({ ...target, method: "prepareQuit" }, { signal: AbortSignal.timeout(10500) })
      .then(({ output }) => output === true, () => false)
    if (confirmed) return true
    await input.rpc.call({ ...target, method: "releaseQuit" }, { signal: AbortSignal.timeout(2000) }).catch(() => undefined)
    await input.failed("changed")
    return false
  }

  const candidates = await read()

  if (candidates?.length === 0) return seal()

  if (!candidates || candidates.some(({ state, directory }) =>
    state?.open !== true || state.modified !== true || !state.targetId || !directory
  )) {
    await input.ask("unknown", ["cancel"])
    return false
  }
  const decision = await input.ask("unsaved", ["save", "discard", "cancel"])

  if (decision === "discard") {
    const current = await read()
    if (!current || current.some(({ sessionID, directory, state }) =>
      !state?.targetId || !directory || state.modified !== true || !candidates.some((previous) =>
        previous.sessionID === sessionID && previous.directory === directory
        && previous.state?.targetId === state.targetId && previous.state.path === state.path)
    )) {
      await input.failed("changed")
      return false
    }
    const results = await Promise.allSettled(
      current.map(async ({ sessionID, directory, state }) => {
        if (!directory || !state?.targetId) throw Error("Package identity unavailable")
        const { output } = await input.rpc.call(
          { rpcID, method: "close", location: { directory }, input: { sessionID, path: state.path, targetId: state.targetId, decision } },
          { signal: AbortSignal.timeout(145_000) },
        )
        Schema.decodeUnknownSync(ClosedReply)(output)
      }),
    )

    if (results.some((result) => result.status === "rejected")) {
      await input.failed("discardFailed")
      return false
    }

    return seal()
  }

  if (decision === "cancel") return false

  for (const { sessionID, directory, state } of candidates) {
    if (!directory || !state?.targetId) return false
    const result = await input.rpc
      .call(
        { rpcID, method: "save", location: { directory }, input: { sessionID, path: state.path, targetId: state.targetId } },
        { signal: AbortSignal.timeout(58000) },
      )
      .then(({ output }) => Schema.decodeUnknownSync(SaveReply)(output))
      .catch(() => undefined)

    if (result?.status === "clean") continue
    if (result?.status === "saved" && result.lastSave.path === state.path) continue
    const unknown = !result || result.status === "unknown" || result.status === "saved"
    await input.failed(unknown ? "saveUnknown" : "saveFailed")
    return false
  }

  return seal()
}

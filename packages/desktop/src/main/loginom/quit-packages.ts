import type { OpenCode } from "@opencode/client"
import { Schema } from "effect"

const Inventory = Schema.Array(
  Schema.Struct({
    sessionID: Schema.String,
    directory: Schema.NullOr(Schema.String),
    state: Schema.NullOr(
      Schema.Struct({
        open: Schema.NullOr(Schema.Boolean),
        path: Schema.NullOr(Schema.String),
        modified: Schema.NullOr(Schema.Boolean),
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
  failed: (key: "saveFailed" | "saveUnknown" | "discardFailed") => Promise<void>
}) {
  const rpcID = "loginom.package-state"

  const read = () =>
    input.rpc
      .call({ rpcID, method: "active", input: {} }, { signal: AbortSignal.timeout(4000) })
      .then(({ output }) =>
        Schema.decodeUnknownSync(Inventory)(output).filter(
          ({ state }) => state?.open !== false && state?.modified !== false,
        ),
      )
      .catch(() => null)

  const candidates = await read()

  if (candidates?.length === 0) return true

  const uncertain = !candidates || candidates.some(({ state, directory }) => state?.open !== true || state.modified !== true || !directory)
  const decision = uncertain
    ? await input.ask("unknown", ["discard", "cancel"])
    : await input.ask("unsaved", ["save", "discard", "cancel"])

  if (decision === "discard") {
    const results = await Promise.allSettled(
      (candidates ?? []).map(async ({ sessionID, directory, state }) => {
        if (!directory || state?.open !== true || state.modified !== true) return
        const { output } = await input.rpc.call(
          { rpcID, method: "close", location: { directory }, input: { sessionID, path: state.path, decision } },
          { signal: AbortSignal.timeout(145_000) },
        )
        Schema.decodeUnknownSync(ClosedReply)(output)
      }),
    )

    if (results.some((result) => result.status === "rejected")) {
      await input.failed("discardFailed")
      return false
    }

    return true
  }

  if (decision === "cancel" || uncertain) return false

  for (const { sessionID, directory, state } of candidates) {
    if (!directory || !state) return false
    const result = await input.rpc
      .call(
        { rpcID, method: "save", location: { directory }, input: { sessionID, path: state.path } },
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

  if ((await read())?.length === 0) return true

  await input.failed("saveUnknown")

  return false
}

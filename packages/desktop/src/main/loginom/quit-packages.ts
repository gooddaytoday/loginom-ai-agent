import type { OpenCode } from "@opencode/client"
import { randomUUID } from "node:crypto"
import { setTimeout } from "node:timers/promises"
import { Schema } from "effect"

const Inventory = Schema.Array(
  Schema.Struct({
    sessionID: Schema.String,
    directory: Schema.NullOr(Schema.String),
    workspaceID: Schema.NullOr(Schema.String),
    title: Schema.NullOr(Schema.String),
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

const isRpcUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

const SaveReply = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["clean", "not_attempted", "needs_destination", "blocked", "unknown"]) }),
  Schema.Struct({
    status: Schema.Literal("saved"),
    lastSave: Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int }),
  }),
])

type Decision = "save" | "discard" | "quitUnchecked" | "cancel"
type QuitPrompt = { kind: "unsaved"; name: string | null; conversation: string | null } | { kind: "unknown" }
const ClosedReply = Schema.Struct({ status: Schema.Literal("closed") })

type Entry = (typeof Inventory.Type)[number]

function packageTarget(entry: Entry) {
  const { directory, workspaceID, sessionID, state } = entry
  if (!directory || state?.open !== true || state.modified !== true || !state.targetId) return
  return {
    location: { directory },
    input: { sessionID, path: state.path, targetId: state.targetId, ...(workspaceID && { workspaceID }) },
    title: entry.title,
  }
}

export async function confirmPackageQuit(input: {
  rpc: Pick<ReturnType<typeof OpenCode.make>["rpc"], "call">
  ask: (prompt: QuitPrompt, choices: readonly Decision[]) => Promise<Decision>
  failed: (key: "saveFailed" | "saveUnknown" | "discardFailed" | "changed") => Promise<void>
}) {
  const rpcID = "loginom.package-state"

  const read = async () => {
    const signal = AbortSignal.timeout(6000)
    const settled = Date.now() + 2000

    while (!signal.aborted) {
      try {
        const { output } = await input.rpc.call({ rpcID, method: "active", input: {} }, { signal })
        const found = Schema.decodeUnknownSync(Inventory)(output).filter(
          ({ state }) => state?.open !== false && state?.modified !== false,
        )

        // While something else reads the window, the state comes back unknown at once. It is known a moment later.
        if (Date.now() >= settled || found.every(({ state }) => typeof state?.modified === "boolean")) return found
        await setTimeout(200, undefined, { signal }).catch(() => undefined)
      } catch (error) {
        // The first request to a cold Location can arrive before its Loginom plugin registers.
        if (!isRpcUnavailable(error)) return

        await setTimeout(100, undefined, { signal }).catch(() => undefined)
      }
    }
  }

  const seal = async (uncheckedSessions: string[]) => {
    const target = { rpcID, input: { attempt: randomUUID() } }
    const confirmed = await input.rpc.call({
      ...target,
      method: "prepareQuit",
      input: { ...target.input, ...(uncheckedSessions.length && { uncheckedSessions }) },
    }, { signal: AbortSignal.timeout(10500) })
      .then(({ output }) => output === true, () => false)
    if (confirmed) return true
    await input.rpc.call({ ...target, method: "releaseQuit" }, { signal: AbortSignal.timeout(2000) }).catch(() => undefined)
    await input.failed("changed")
    return false
  }

  const quitUnchecked = async () =>
    await input.ask({ kind: "unknown" }, ["quitUnchecked", "cancel"]) === "quitUnchecked"

  const inventory = await read()

  if (!inventory) return quitUnchecked()

  const candidates = inventory.map(packageTarget).filter((target) => target !== undefined)
  const unchecked = inventory.filter((entry) => !packageTarget(entry))

  const choices = []

  for (const target of candidates) {
    const decision = await input.ask({
      kind: "unsaved",
      name: target.input.path?.split(/[/\\]/).at(-1) || null,
      conversation: target.title,
    }, ["save", "discard", "cancel"])

    if (decision !== "save" && decision !== "discard") return false

    choices.push({ target, decision })
  }

  if (unchecked.length && !(await quitUnchecked())) return false

  for (const { target, decision } of choices) {
    if (decision !== "save") continue
    const { location, input: action } = target
    const result = await input.rpc
      .call(
        { rpcID, method: "save", location, input: action },
        { signal: AbortSignal.timeout(58000) },
      )
      .then(({ output }) => Schema.decodeUnknownSync(SaveReply)(output))
      .catch(() => undefined)

    if (result?.status === "clean") continue
    if (result?.status === "saved" && result.lastSave.path === action.path) continue
    const unknown = !result || result.status === "unknown" || result.status === "saved"
    await input.failed(unknown ? "saveUnknown" : "saveFailed")
    return false
  }

  const discards = choices.filter(({ decision }) => decision === "discard")
  if (discards.length) {
    const current = await read()

    if (!current || !current.every((entry) => {
      const target = packageTarget(entry)

      if (target) return candidates.some((candidate) => samePackage(candidate, target))

      return unchecked.some((previous) => previous.sessionID === entry.sessionID &&
        previous.directory === entry.directory && previous.workspaceID === entry.workspaceID)
    })) {
      await input.failed("changed")
      return false
    }

    const currentTargets = current.map(packageTarget)
    const results = await Promise.allSettled(discards.values()
      .filter(({ target }) => currentTargets.some((entry) => entry && samePackage(entry, target)))
      .map(async ({ target: { location, input: action }, decision }) => {
        const { output } = await input.rpc.call(
          { rpcID, method: "close", location, input: { ...action, decision } },
          { signal: AbortSignal.timeout(145_000) },
        )
        Schema.decodeUnknownSync(ClosedReply)(output)
      }))
    if (results.some((result) => result.status === "rejected")) {
      await input.failed("discardFailed")
      return false
    }
  }

  return seal(unchecked.flatMap(({ sessionID, state }) => !state || state.modified === null ? [sessionID] : []))
}

type PackageTarget = NonNullable<ReturnType<typeof packageTarget>>

function samePackage(left: PackageTarget, right: PackageTarget) {
  return left.input.sessionID === right.input.sessionID && left.input.path === right.input.path
    && left.input.targetId === right.input.targetId && left.location.directory === right.location.directory
    && left.input.workspaceID === right.input.workspaceID
}

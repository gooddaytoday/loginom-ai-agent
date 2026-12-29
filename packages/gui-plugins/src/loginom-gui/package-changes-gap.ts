import { CopyReviewSkip } from "@loginom-ai-agent/loginom-host/package-review"
import type { SessionMessageInfo, SessionMessageToolStateCompleted } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { decodePackageChanges } from "./package-changes-data"
import { readCopy } from "./package-schema/marks"
import { decodeFacts, savedPackagePath } from "./step-phrase"

type Metadata = NonNullable<SessionMessageToolStateCompleted["metadata"]>

/** Why a Save of the copy has no card of its own. `unchanged`: it was compared, and the scenario is the same. */
export type GapReason = typeof CopyReviewSkip.Type | "deferred" | "unchanged"

/** The step that says it, and the copy as far as its receipt names one. */
export type CopyGap = { reason: GapReason; copyPath?: string; messageID: string; partID: string }

// The runtime names every copy so. The name proves nothing: it only tells when the older messages are worth reading.
const copyName = / — правка агента(?: \d+)?\.lgp$/

const decodeSkip = Schema.decodeUnknownOption(CopyReviewSkip)

/** What the last of these steps that tells how a Save compared says. Nothing for changes: they have their card. */
export function copyGap(turn: readonly SessionMessageInfo[]): CopyGap | undefined {
  const last = steps(turn).findLast(({ metadata }) => outcome(metadata))
  const reason = last && outcome(last.metadata)

  if (!reason || reason === "changes") return

  return { reason, copyPath: receiptPath(last.metadata), messageID: last.messageID, partID: last.partID }
}

/**
 * The Save of a copy that this turn made without a word about its comparison, as versions before the reasons did. A later
 * version is silent about a copy that already has its card: after an undone Save that card still stands. So a copy with any
 * outcome before is not named. `made`: a `dock_prepare` in this history calls the package a copy; without one it may be not.
 */
export function silentCopy(history: readonly SessionMessageInfo[], turn: readonly SessionMessageInfo[]) {
  const save = steps(turn).findLast(savedPath)
  const copyPath = save && savedPath(save)

  if (!copyPath || copyGap(turn)) return
  const known = history.slice(0, history.findIndex((message) => message.id === turn.at(-1)?.id) + 1)

  if (namesOutcome(known, copyPath)) return
  const made = makesCopy(known, copyPath)

  return made || copyName.test(copyPath) ? { copyPath, messageID: save.messageID, partID: save.partID, made } : undefined
}

/** Whether these steps made this copy, or opened it again. */
export function makesCopy(messages: readonly SessionMessageInfo[], copy: string) {
  return steps(messages).some(({ metadata }) => Option.getOrUndefined(readCopy(metadata.loginom))?.agentCopy?.path === copy)
}

/** Whether these steps tell how a Save of this copy compared. An outcome without a path can be of any copy. */
export function namesOutcome(messages: readonly SessionMessageInfo[], copy: string) {
  return steps(messages).some(({ metadata }) => {
    if (!outcome(metadata)) return false
    const compared = Option.getOrUndefined(decodePackageChanges(metadata))?.loginomPackageChanges

    return (compared?.copyPath ?? receiptPath(metadata) ?? copy) === copy
  })
}

export function steps(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) =>
    message.type !== "assistant"
      ? []
      : message.content.flatMap((part) =>
          part.type === "tool" && part.state.status === "completed"
            ? [{ messageID: message.id, partID: part.id, name: part.name, metadata: part.state.metadata ?? {} }]
            : [],
        ),
  )
}

/** What a step tells about the comparison of a saved copy. */
export function outcome(metadata: Metadata): GapReason | "changes" | undefined {
  if (metadata.loginomPackageChanges) return "changes"

  if (metadata.loginomPackageUnchanged === true) return "unchanged"

  if (metadata.loginomCopyReviewDeferred === true) return "deferred"

  if (metadata.loginomCopyReviewSkipped !== undefined) return Option.getOrUndefined(decodeSkip(metadata.loginomCopyReviewSkipped))
}

// Only the agent's own Save: an inspection repeats the receipt of a Save, and an autosave leaves none.
const savedPath = ({ name, metadata }: ReturnType<typeof steps>[number]) =>
  name === "loginom_dock_action_run" ? receiptPath(metadata) : undefined

function receiptPath(metadata: Metadata) {
  const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))

  return facts?.kind === "save" && facts.status === "SUCCEEDED" ? savedPackagePath(facts) : undefined
}

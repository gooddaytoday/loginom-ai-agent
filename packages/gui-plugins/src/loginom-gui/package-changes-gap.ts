import { CopyReviewSkip } from "@loginom-ai-agent/loginom-host/package-review"
import type { SessionMessageInfo, SessionMessageToolStateCompleted } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { decodePackageChanges } from "./package-changes-data"
import { readCopy } from "./package-schema/marks"
import { decodeFacts, savedPackagePath } from "./step-phrase"

type Metadata = NonNullable<SessionMessageToolStateCompleted["metadata"]>

/** Why the latest Save of the copy has no card of its own. `unchanged`: it was compared, and the scenario is the same. */
export type CopyGap = typeof CopyReviewSkip.Type | "deferred" | "unchanged"

const decodeSkip = Schema.decodeUnknownOption(CopyReviewSkip)

/** What the last of these steps that tells how a Save compared says. Nothing for changes: they have their card. */
export function copyGap(turn: readonly SessionMessageInfo[]): CopyGap | undefined {
  const last = steps(turn).findLast(({ metadata }) => outcome(metadata))
  const said = last && outcome(last.metadata)

  return said === "changes" ? undefined : said
}

/**
 * The copy that this turn saved without a word about its comparison, as versions before the reasons did. A later version is
 * silent about a copy that already has its card: after an undone Save that card still stands. So a copy with any outcome
 * before is not named, nor is a package that no `dock_prepare` in this history calls a copy.
 */
export function silentCopy(history: readonly SessionMessageInfo[], turn: readonly SessionMessageInfo[]) {
  const copy = steps(turn).flatMap((step) => savedPath(step) ?? []).at(-1)

  if (!copy || copyGap(turn)) return
  const known = history.slice(0, history.findIndex((message) => message.id === turn.at(-1)?.id) + 1)

  if (namesOutcome(known, copy)) return

  return steps(known).some(({ metadata }) => Option.getOrUndefined(readCopy(metadata.loginom))?.agentCopy?.path === copy)
    ? copy
    : undefined
}

/** Whether these steps tell how a Save of this copy compared. An outcome without a path can be of any copy. */
export function namesOutcome(messages: readonly SessionMessageInfo[], copy: string) {
  return steps(messages).some(({ metadata }) => {
    if (!outcome(metadata)) return false
    const compared = Option.getOrUndefined(decodePackageChanges(metadata))?.loginomPackageChanges

    return (compared?.copyPath ?? receiptPath(metadata) ?? copy) === copy
  })
}

function steps(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) =>
    message.type !== "assistant"
      ? []
      : message.content.flatMap((part) =>
          part.type === "tool" && part.state.status === "completed"
            ? [{ name: part.name, metadata: part.state.metadata ?? {} }]
            : [],
        ),
  )
}

function outcome(metadata: Metadata): CopyGap | "changes" | undefined {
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

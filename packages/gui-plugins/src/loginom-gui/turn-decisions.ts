import { decisionLines, decisionsMarker, decisionsReportTool, readDecisions, type DecisionsRecord } from "@loginom-ai-agent/loginom-agent/decisions"
import type { findReview } from "./package-review-machine"

const mostChanges = 3

type Change = NonNullable<DecisionsRecord["changes"]>[number]

/** What the agent settled for the person in a turn: what is in sight, and the rest behind the button. */
export function turnDecisions(messages: Parameters<typeof findReview>[0]) {
  const report = acceptedReport(messages)

  if (!report) return
  const { shown, rest: lines } = decisionLines(report)
  const all = (report.changes ?? []).map(unbroken)
  const changes = all.slice(mostChanges)
  // A first report has nothing to compare with, so its conclusion would be about no change.
  const conclusion = report.changes && report.conclusion

  if (!shown.length && !lines.length && !report.question && !all.length && !conclusion) return

  return {
    changes: all.slice(0, mostChanges),
    conclusion,
    lines: shown,
    question: report.question,
    rest: changes.length || lines.length ? { label: restLabel(), changes, lines } : undefined,
  }

  /** The button says what it opens. */
  function restLabel() {
    if (changes.length) return lines.length ? "more" : "moreTotals"

    return shown.length ? "moreDecisions" : "decisions"
  }
}

function acceptedReport(messages: Parameters<typeof findReview>[0]) {
  for (const message of messages.toReversed()) {
    for (const part of message.content.toReversed()) {
      if (part.type !== "tool" || part.name !== decisionsReportTool || part.state?.status !== "completed") continue
      const report = readDecisions(part.state.metadata?.[decisionsMarker])

      if (report) return report
    }
  }
}

/** The digit groups of a number stay on one line. */
function unbroken(change: Change): Change {
  const join = (value: string) => value.replace(/(?<=\d) (?=\d)/g, "\u00a0")

  return { name: change.name, before: join(change.before), after: join(change.after) }
}

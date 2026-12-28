import { Option, Schema } from "effect"

// «Решил за вас» under an answer with a calculation: what the agent settled for the person without being told, and what is
// strange in the data. A record of its own, as the fix report: a card with a field that an earlier version of the
// application does not know has no card there.
export const decisionsReportTool = "loginom_decisions_report"
export const decisionsMarker = "loginomDecisions"

const Effect = Schema.Literals(["result", "detail"])

export const DecisionsReport = Schema.Struct({
  version: Schema.Literal(1),
  // The conditions of the person's request, one by one.
  request: Schema.Array(
    Schema.Struct({ text: Schema.NonEmptyString, status: Schema.Literals(["done", "not_done", "unchecked"]) }),
  ),
  // The rules chosen for the person, the weightiest first. result: another choice would change a number or a conclusion.
  decisions: Schema.Array(Schema.Struct({ text: Schema.NonEmptyString, effect: Effect })),
  // One item for each fact that the application found in the files.
  data: Schema.Array(
    Schema.Struct({ fact: Schema.NonEmptyString, text: Schema.NonEmptyString, effect: Schema.Literals(["result", "none"]) }),
  ),
  question: Schema.optionalKey(Schema.NonEmptyString),
  // After a change of an earlier result.
  changes: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, before: Schema.NonEmptyString, after: Schema.NonEmptyString })),
  ),
  conclusion: Schema.optionalKey(Schema.NonEmptyString),
})
export type DecisionsReport = typeof DecisionsReport.Type

export type DataFact = { id: string; text: string }

const longestLine = 200
const mostShown = 3
const decode = Schema.decodeUnknownOption(DecisionsReport)

/** The record of an accepted report, or nothing. */
export const readDecisions = (input: unknown) => Option.getOrUndefined(decode(input))

/** `facts`: what the application found in the files of the conversation; `earlier`: it has given a result before. */
export function validateDecisions(
  report: DecisionsReport,
  facts: readonly DataFact[],
  { earlier = false }: { earlier?: boolean } = {},
): string | undefined {
  if (!report.request.length) return "request is empty: list the conditions of the person's request, each with its status."
  const told = report.data.map((item) => item.fact)
  const missing = facts.filter((fact) => !told.includes(fact.id))
  if (missing.length)
    return `data has no item for: ${missing.map((fact) => `${fact.id} (${fact.text})`).join("; ")}. Say for each how the calculation treats it, or that it does not touch the result.`
  const unknown = told.filter((id, index) => !facts.some((fact) => fact.id === id) || told.indexOf(id) !== index)
  if (unknown.length)
    return `data names each fact of the application once. Not among them or repeated: ${unknown.join(", ")}. What you found yourself belongs to decisions.`
  for (const part of ["request", "decisions", "data"] as const) {
    const long = report[part].findIndex((item) => item.text.length > longestLine)
    if (long >= 0) return `${part} ${long + 1}: one phrase of at most ${longestLine} characters.`
  }
  if (report.question && (!/^[^?]+\?$/.test(report.question.trim()) || report.question.length > longestLine))
    return `question: one question of at most ${longestLine} characters, or none.`
  if (earlier && !report.changes)
    return "changes is missing: this conversation has given a result before. Name each total that changed, before and after; an empty list if none did."
  if (earlier && !report.conclusion)
    return "conclusion is missing: say in one phrase what the change means for the person's conclusions."
}

/** The lines a person sees at once, and those behind the button. */
export function decisionLines(report: DecisionsReport) {
  const heavy = (item: { effect: string }) => item.effect === "result"
  const lines = [
    ...report.request.filter((item) => item.status !== "done"),
    ...report.decisions.filter(heavy),
    ...report.data.filter(heavy),
  ]
  const light = [...report.decisions, ...report.data].filter((item) => !heavy(item))
  const texts = (items: readonly { text: string }[]) => [...new Set(items.map((item) => item.text))]
  const first = texts(lines)
  return {
    shown: first.slice(0, mostShown),
    rest: [...first.slice(mostShown), ...texts(light).filter((text) => !first.includes(text))],
  }
}

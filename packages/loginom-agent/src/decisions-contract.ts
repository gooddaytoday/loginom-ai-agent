import { Option, Schema } from "effect"

// «Решил за вас» under an answer with a calculation: what the agent settled for the person without being told, and what is
// strange in the data. A record of its own, as the fix report: a card with a field that an earlier version of the
// application does not know has no card there.
export const decisionsReportTool = "loginom_decisions_report"
export const decisionsMarker = "loginomDecisions"

// result: another choice would change a number or a conclusion. told: the user has settled it, so it is no decision of the
// agent's; without this word the agent lists the user's own correction first.
const Effect = Schema.Literals(["result", "detail", "told"])

export const DecisionsReport = Schema.Struct({
  version: Schema.Literal(1),
  // The conditions of the person's request, one by one.
  request: Schema.Array(
    Schema.Struct({ text: Schema.NonEmptyString, status: Schema.Literals(["done", "not_done", "unchecked"]) }),
  ),
  // The rules chosen for the person, the weightiest first.
  decisions: Schema.Array(Schema.Struct({ text: Schema.NonEmptyString, effect: Effect })),
  // One item for each fact that the application found in the files.
  data: Schema.Array(
    Schema.Struct({ fact: Schema.NonEmptyString, text: Schema.NonEmptyString, effect: Schema.Literals(["result", "none", "told"]) }),
  ),
  // The main numbers of the answer, as it writes them. A later report names the same ones, so that the application can tell
  // what changed: by then the model may have lost the earlier answer.
  totals: Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, value: Schema.NonEmptyString })),
  question: Schema.optionalKey(Schema.NonEmptyString),
  // What a change of these numbers means for the person.
  conclusion: Schema.optionalKey(Schema.NonEmptyString),
})
export type DecisionsReport = typeof DecisionsReport.Type
type Totals = DecisionsReport["totals"]

/** An accepted report as the conversation keeps it. */
export const DecisionsRecord = Schema.Struct({
  ...DecisionsReport.fields,
  changes: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, before: Schema.String, after: Schema.String }))),
})
export type DecisionsRecord = typeof DecisionsRecord.Type

export type DataFact = { id: string; text: string }

const longestLine = 200
const mostShown = 3
const mostTotals = 5
/** The value of a total that the answer no longer has. */
const gone = "нет"
/** The earlier totals that a new report has to give again. */
export const standingTotals = (totals: Totals) => totals.filter((total) => total.value !== gone)
const decode = Schema.decodeUnknownOption(DecisionsRecord)

/** The record of an accepted report, or nothing. */
export const readDecisions = (input: unknown) => Option.getOrUndefined(decode(input))

// One number and its unit, which has no digits: not «12/15», a date or «3 ч 20 мин». A lone separator before three digits,
// as in «1,234», parts a thousand or a fraction, so such a value is not read.
const oneNumber = /^([-−]?)(?![1-9]\d{0,2}[.,]\d{3}(?!\d))(0|[1-9]\d*|[1-9]\d{0,2}(?:\s\d{3})+)(?:[.,](\d+))?(\D*)$/
const compact = (value: string) => value.replace(/\s/g, "")

/** The number as digits, so that a long one loses nothing, or undefined when the value has another way to be read. */
function readNumber(value: string) {
  const [, sign, whole, fraction = "", unit] = oneNumber.exec(value.trim()) ?? []
  return whole === undefined ? undefined : [sign && "-", compact(whole), fraction.replace(/0+$/, ""), compact(unit!)].join("|")
}

/**
 * Whether two values are the same: one number with one unit, however it is written, or else the same text, spaces aside.
 * In doubt they differ: a change that nobody is told of is worse than one told for nothing.
 */
export function sameValue(one: string, other: string) {
  const number = readNumber(one)
  return compact(one) === compact(other) || (number !== undefined && number === readNumber(other))
}

/** The totals whose value is another one now. */
export function changedTotals(before: Totals, after: Totals) {
  return before.flatMap(({ name, value }) => {
    const now = after.find((total) => total.name === name)
    return now && !sameValue(now.value, value) ? [{ name, before: value, after: now.value }] : []
  })
}

/** `facts`: what the application found in the files of the conversation; `earlier`: the totals of the report before. */
export function validateDecisions(
  report: DecisionsReport,
  facts: readonly DataFact[],
  earlier: Totals = [],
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
  const chosen = report.data.filter((item) => item.effect === "result")
  if (chosen.length && !report.question)
    return `question is missing: you chose how to treat ${chosen.map((item) => item.fact).join(", ")}, and that moves the result. Ask the one question whose answer would move it most. A treatment that the user has named has effect told.`
  if (report.question && (!/^[^?]+\?$/.test(report.question.trim()) || report.question.length > longestLine))
    return `question: one question of at most ${longestLine} characters, or none.`
  const names = report.totals.map((total) => total.name)
  const fresh = names.filter((name) => !earlier.some((total) => total.name === name))
  if (fresh.length > mostTotals || new Set(names).size < names.length)
    return `totals: the main numbers of the answer, each once, at most ${mostTotals} new ones.`
  const lost = standingTotals(earlier).filter((total) => !names.includes(total.name))
  if (lost.length)
    return `totals has no ${lost.map((total) => `«${total.name}» (it was ${total.value})`).join(", ")}: give the value now under the same name, or «${gone}» if it is no longer counted.`
  if (changedTotals(earlier, report.totals).length && !report.conclusion)
    return "conclusion is missing: a total has changed since the earlier report. Say in one phrase what that means for the person's conclusions."
}

/** The lines a person sees at once, and those behind the button. */
export function decisionLines(report: DecisionsReport) {
  const heavy = (item: { effect: string }) => item.effect === "result"
  const lines = [
    ...report.request.filter((item) => item.status !== "done"),
    ...report.decisions.filter(heavy),
    ...report.data.filter(heavy),
  ]
  const light = [...report.decisions, ...report.data].filter((item) => !heavy(item) && item.effect !== "told")
  const texts = (items: readonly { text: string }[]) => [...new Set(items.map((item) => item.text))]
  const first = texts(lines)
  return {
    shown: first.slice(0, mostShown),
    rest: [...first.slice(mostShown), ...texts(light).filter((text) => !first.includes(text))],
  }
}

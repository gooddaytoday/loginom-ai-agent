import {
  changedFindings,
  fixNumbersSource,
  groupBlocksFindingId,
  isOffer,
  offerFindingIds,
  packageFixMarker,
  packageFixReportTool,
  packageReviewMarker,
  packageReviewPlanMarker,
  packageReviewReportTool,
  readPackageFixRecord,
  readPackageReviewPlan,
  readPackageReviewReport,
  samePackage,
  tidySchemeFindingId,
  type PackageFixRecord,
  type PackageReviewFinding,
  type PackageReviewPlan,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import { stepShown } from "@loginom-ai-agent/loginom-agent/step-attempts"
import type { SessionMessageInfo, SessionMessageUser } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { uploadName } from "./import-source-label"

export { samePackage }

type Finding = typeof PackageReviewFinding.Type

type Approach = Finding["approaches"][number]

type FindingSelection = { approachId: string; note: string }

type Parts = Parameters<typeof findReview>[0][number]["content"]

type ReviewHistoryMessage = Pick<SessionMessageInfo, "id" | "type"> & Pick<SessionMessageUser, "metadata"> & {
  readonly content?: Parts
}

export type ReviewSelectionState = {
  selected: Record<string, FindingSelection>
  /** What the person decided. The agent's advice fills in the rest and is named so, on the card and in the request. */
  answered: Record<string, true>
  /** The question the person came back to. */
  asking?: string
  submission:
    | { kind: "idle" }
    | { kind: "sending"; id: string; plan: PackageReviewPlan }
    | { kind: "failed"; id: string; plan: PackageReviewPlan }
}

// Reports saved before `group`: only a defect the inspection itself confirmed is said to distort the total.
export function findingGroup(finding: Finding) {
  if (finding.group) return finding.group

  if (finding.category === "readability") return "reading"

  return finding.category === "error" && (finding.kind ?? "fix") === "fix" ? "total" : "future"
}

/**
 * «Навести порядок в схеме» is an offer beside the findings: no list, question or number on the card has it. Its names
 * and blocks are two findings of the report and one offer for the person.
 */
export function splitOffer(report: PackageReviewReport) {
  const offer = offerFindingIds.flatMap((id) => report.findings.filter((finding) => finding.id === id))

  return { rest: offer.length ? { ...report, findings: report.findings.filter((finding) => !isOffer(finding.id)) } : report, offer }
}

/** Whether these findings are only that offer: the card and the request then speak of the diagram and count nothing. */
export const onlyOffer = (findingIDs: readonly string[]) => findingIDs.length > 0 && findingIDs.every(isOffer)

/** The blocks and the steps that go into each. The report tool has checked these lines against the nodes. */
export const blockList = (finding: Finding) =>
  finding.evidence.split("\n").filter((line) => line.trim()).map((line) => {
    const [name, ...steps] = line.split(" ← ")

    return { name: name.trim(), steps: steps.join(" ← ").trim() }
  })

/** The card's top line. `priced: false` means that numbers could change and nobody has calculated how much. */
export function reviewHeadline(report: PackageReviewReport) {
  const errors = report.findings.filter((finding) => finding.confirmed).length

  if (!report.findings.length) return { kind: "clean" as const, priced: false }

  if (report.impact && errors) return { kind: "impact" as const, text: report.impact, priced: true }

  const priced = !report.findings.some(
    (finding) => findingGroup(finding) === "total" || (finding.kind === "decision" && findingGroup(finding) !== "reading"),
  )

  if (errors) return { kind: "errors" as const, count: errors, priced }

  return { kind: "findings" as const, count: report.findings.length, priced }
}

// Owner decision base-skills-set: one «Исправить» button. Fixes and decisions start with their recommended approach, a
// note waits until the person adds it, and a finding whose answer is «leave as is» is not part of the fix.
export function initialReviewSelectionState(report?: PackageReviewReport): ReviewSelectionState {
  return {
    selected: Object.fromEntries((report?.findings ?? []).flatMap((finding) => advised(finding))),
    answered: {},
    submission: { kind: "idle" },
  }
}

/** A further round: what an earlier one did not finish, with the approach it was sent with. */
export function retrySelectionState(report: PackageReviewReport, outcome: ReviewOutcome): ReviewSelectionState {
  return {
    selected: Object.fromEntries(
      outcome.items.flatMap(({ item, status }) => {
        const finding = report.findings.find((finding) => finding.id === item.findingId)
        const approachId = item.approachId ?? (finding && proposedApproach(finding)?.id)

        return !unfinished({ item, status }) || !approachId ? [] : [[item.findingId, { approachId, note: item.note ?? "" }] as const]
      }),
    ),
    answered: Object.fromEntries(outcome.items.map(({ item }) => [item.findingId, true as const])),
    submission: { kind: "idle" },
  }
}

export type ReviewDraftState = {
  selection: ReviewSelectionState
  request?: ReturnType<typeof buildReviewSubmission>
}

/** What a card starts from: the agent's advice, or after a round what is left of it. */
export function reviewDraftState(report: PackageReviewReport, rounds: readonly ReviewRound[]): ReviewDraftState {
  return {
    selection: rounds.length ? retrySelectionState(report, reviewOutcome(rounds)) : initialReviewSelectionState(report),
  }
}

function advised(finding: Finding) {
  const approach = finding.approaches.find((item) => item.recommended) ?? finding.approaches[0]

  if (finding.kind === "note" || !approach || keeps(approach)) return []

  return [[finding.id, { approachId: approach.id, note: "" }] as const]
}

/** Reports saved before `keep` name the answer that changes nothing in its label. */
export function keeps(approach: Approach) {
  return approach.keep ?? /^(оставить как есть|leave (it )?as is)/i.test(approach.label)
}

/** What the agent would do with a finding, unless it only has advice for the person or «leave as is». */
export function proposedApproach(finding: Finding) {
  const edits = finding.approaches.filter((approach) => !keeps(approach))

  return edits.find((approach) => approach.recommended) ?? edits[0]
}

export function getFindingSelection(state: ReviewSelectionState, findingId: string) {
  return Object.hasOwn(state.selected, findingId) ? state.selected[findingId] : undefined
}

/** Answers a finding. No approach, or one that changes nothing, takes it out of the fix. */
export function chooseApproach(
  state: ReviewSelectionState,
  finding: Finding,
  approachId: string | undefined,
): ReviewSelectionState {
  const approach = finding.approaches.find((item) => item.id === approachId)
  const selected = { ...state.selected }

  if (!approach || keeps(approach)) delete selected[finding.id]
  else
    Object.defineProperty(selected, finding.id, {
      value: { approachId: approach.id, note: getFindingSelection(state, finding.id)?.note ?? "" },
      enumerable: true,
      configurable: true,
      writable: true,
    })

  return { ...state, selected, answered: { ...state.answered, [finding.id]: true }, asking: undefined }
}

/** «Изменить»: the question comes back, and until it is answered the agent's advice holds. */
export function askAgain(state: ReviewSelectionState, finding: Finding): ReviewSelectionState {
  const { [finding.id]: _selected, ...selected } = state.selected
  const { [finding.id]: _answered, ...answered } = state.answered

  return { ...state, selected: { ...selected, ...Object.fromEntries(advised(finding)) }, answered, asking: finding.id }
}

/** Only decisions that can change numbers are asked; another one keeps the agent's advice until the person opens it. */
export const asked = (finding: Finding) => finding.kind === "decision" && findingGroup(finding) !== "reading"

/** The one question on screen: the one the person came back to, or the next in line. */
export function reviewQuestion(report: Pick<PackageReviewReport, "findings">, state: ReviewSelectionState) {
  const questions = report.findings.filter((finding) => asked(finding) || finding.id === state.asking)
  const open = questions.filter((finding) => !Object.hasOwn(state.answered, finding.id))
  const finding = open.find((finding) => finding.id === state.asking) ?? open[0]

  return finding && { finding, index: questions.indexOf(finding) + 1, total: questions.length }
}

export type ReviewRow = {
  finding: Finding
  approach?: Approach
  /** Who chose it: the person, or the agent's advice for a question nobody answered. A fix needs no word about it. */
  by?: "person" | "agent" | "added" | "removed"
}

/** Every finding once, by what becomes of it, so the lists add up to the number on top. */
export function reviewLists(report: PackageReviewReport, state: ReviewSelectionState) {
  const lists: Record<"fix" | "leave" | "note", ReviewRow[]> = { fix: [], leave: [], note: [] }

  for (const finding of report.findings) {
    const selection = getFindingSelection(state, finding.id)
    const answered = Object.hasOwn(state.answered, finding.id)
    const decided = finding.kind === "decision" ? (answered ? "person" : "agent") : undefined

    if (selection)
      lists.fix.push({
        finding,
        approach: finding.approaches.find((approach) => approach.id === selection.approachId),
        by: finding.kind === "note" ? "added" : decided,
      })
    else if (finding.kind === "note") lists.note.push({ finding, approach: proposedApproach(finding) })
    else lists.leave.push({ finding, by: decided ?? "removed" })
  }

  return lists
}

/** Questions the agent settles by its own advice. */
export const unanswered = (report: PackageReviewReport, state: ReviewSelectionState) =>
  report.findings.filter((finding) => finding.kind === "decision" && !Object.hasOwn(state.answered, finding.id)).length

/** The report as the card prints it: uploaded files by their names. The request to the agent keeps the stored ones. */
export function readableReport(report: PackageReviewReport): PackageReviewReport {
  const node = (item: PackageReviewReport["findings"][number]["nodes"][number]) => ({ ...item, label: uploadName(item.label) })

  return {
    ...report,
    summary: uploadName(report.summary),
    exportsPresent: report.exportsPresent.map(node),
    findings: report.findings.map((finding) => ({
      ...finding,
      title: uploadName(finding.title),
      evidence: uploadName(finding.evidence),
      nodes: finding.nodes.map(node),
      approaches: finding.approaches.map((approach) => ({
        ...approach,
        label: uploadName(approach.label),
        description: uploadName(approach.description),
      })),
    })),
  }
}

export function setFindingNote(state: ReviewSelectionState, findingId: string, note: string): ReviewSelectionState {
  const selection = getFindingSelection(state, findingId)

  if (!selection) return state

  return { ...state, selected: { ...state.selected, [findingId]: { ...selection, note } } }
}

export function selectedCount(state: ReviewSelectionState) {
  return Object.keys(state.selected).length
}

/** The published report of a turn. A call that did not finish, or whose report does not read, is not one. */
export function findReview(
  messages: readonly {
    readonly id: string
    readonly content: readonly {
      readonly type: string
      readonly id?: string
      readonly name?: string
      // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- SAFETY: every reader decodes its own value by schema.
      readonly state?: { readonly status: string; readonly metadata?: Readonly<Record<string, unknown>> }
    }[]
  }[],
) {
  for (const message of messages.toReversed()) {
    for (const part of message.content.toReversed()) {
      if (part.type !== "tool" || part.name !== packageReviewReportTool || part.state?.status !== "completed") continue
      const report = readPackageReviewReport(part.state.metadata?.[packageReviewMarker])

      if (report) return { messageID: message.id, partID: part.id, report }
    }
  }
}

export function buildReviewSubmission(
  report: PackageReviewReport,
  turnID: string,
  state: ReviewSelectionState,
  outcome?: ReviewOutcome,
) {
  const { rest, offer } = splitOffer(report)

  // Names come after the fixes, so that they describe what the nodes do in the end.
  const selected = [...rest.findings, ...offer].flatMap<PackageReviewPlan["selected"][number]>((finding) => {
    const selection = getFindingSelection(state, finding.id)

    if (!selection) return []

    const note = selection.note.trim()
    const approach = finding.approaches.find((approach) => approach.id === selection.approachId)

    return [{
      findingId: finding.id,
      title: finding.title,
      approachId: selection.approachId,
      ...(approach && { approachLabel: approach.label }),
      ...(note && { note }),
    }]
  })

  return formatReviewSubmission(report, {
    version: 1,
    reviewTurnID: turnID,
    packagePath: report.packagePath,
    packageName: report.packageName,
    mode: "batch",
    selected,
    customItems: [],
  }, { answered: state.answered, outcome })
}

export function formatReviewSubmission(
  report: PackageReviewReport,
  plan: PackageReviewPlan,
  context: { answered: ReviewSelectionState["answered"]; outcome?: ReviewOutcome },
) {
  const { answered, outcome } = context
  const named = plan.selected.some((item) => item.findingId === tidySchemeFindingId)
  const gathered = plan.selected.some((item) => item.findingId === groupBlocksFindingId)
  const tidied = named || gathered
  const fixes = plan.selected.filter((item) => !isOffer(item.findingId)).length + plan.customItems.length

  const prompt = [
    `Внеси выбранные улучшения в пакет «${plan.packageName}» по пути «${plan.packagePath}».`,
    "Активируй навык workflow-refactor и работай на рабочей копии пакета. Решение о сохранении, замене или отмене оставь аналитику.",
    `Режим «Все выбранные подряд»: выполни все пункты последовательно за один ход${fixes ? " и проверь результат каждого" : ""}.`,
    "Выбор в карточке — согласие аналитика на эти действия в рабочей копии, включая удаление и замену узлов: выполняй их и не переспрашивай.",
  ]

  if (outcome)
    prompt.push(
      "Это продолжение исправления, начатого в этом разговоре: работай в той же рабочей копии и сделанное не повторяй. Прежде чем править снова, посмотри по схеме, что от прошлой попытки уже есть.",
    )

  if (named)
    prompt.push("Ради названий узлов ничего не выполняй, ни до, ни после: переименование готовый расчёт не сбрасывает.")

  if (gathered)
    prompt.push(
      "Блоки собери последними, узлы находи по GUID. Сборка блока сбрасывает готовый расчёт: пересчитай один раз, после всех блоков, и только если навык считает такой запуск безвредным. Иначе не запускай и скажи об этом в итоге.",
    )

  if (fixes && report.exportsPresent.length) {
    const exports = report.exportsPresent.map((node) => node.label).join(", ")
    prompt.push(`Узлы выгрузки: ${exports}. Перед их запуском приложение само спросит аналитика, в чате о них не спрашивай.`)
  }

  if (plan.selected.length) {
    const findings = plan.selected.map((item, index) => {
      const finding = report.findings.find((finding) => finding.id === item.findingId)
      const offer = isOffer(item.findingId)

      // Default captions repeat, so only the GUID tells such nodes apart.
      const nodes = finding?.nodes.map(
        (node) => (node.module ? `${node.module} → ${node.label}` : node.label) + (offer && node.guid ? ` (${node.guid})` : ""),
      )

      const approach = finding?.approaches.find((approach) => approach.id === item.approachId)
      const approachLabel = item.approachLabel ?? item.approachId
      const lines = [`${index + 1}. ${item.title}`, `   findingId: ${item.findingId}`]

      if (nodes?.length) lines.push(`   Узлы: ${nodes.join(", ")}.`)

      if (offer && finding) {
        const heading =
          finding.id === groupBlocksFindingId ? "Блок ← его узлы, подряд из списка выше, подписи до переименования" : "Было → станет"

        lines.push(`   ${heading}:\n${finding.evidence.replace(/^/gm, "   ")}`)
      }

      const before = outcome?.items.find((entry) => entry.item.findingId === item.findingId)

      // Who chose the answer of an earlier round is not kept, so a further round does not say.
      const approachTitle =
        finding?.kind !== "decision" ? "Подход"
        : before ? "Выбранный ответ"
        : Object.hasOwn(answered, item.findingId) ? "Решение аналитика"
        : "Аналитик не ответил, действуй по своему совету"

      if (approachLabel) lines.push(`   ${approachTitle}: ${approachLabel}${approach ? ` — ${approach.description}` : ""}`)

      if (item.note) {
        const noteLabel = item.customMode
          ? "Свой вариант пользователя (имеет приоритет над подходами из отчёта)"
          : "Уточнение пользователя (имеет приоритет над выбранным подходом)"

        lines.push(`   ${noteLabel}: ${item.note}`)
      }

      if (before?.status === "unchecked")
        lines.push(`   В прошлый раз ${offer ? "сделано не всё" : "изменено, но не проверено"}: ${before.text}`)

      if (before?.status === "failed") lines.push(`   В прошлый раз не вышло: ${before.text}`)

      return lines.join("\n")
    })

    prompt.push(`Выбранные замечания из проверки:\n${findings.join("\n")}`)
  }

  if (plan.customItems.length) {
    const items = plan.customItems.map((text, index) => `${plan.selected.length + index + 1}. ${text}`)
    prompt.push(`Свои улучшения пользователя:\n${items.join("\n")}`)
  }

  const told = fixes
    ? `«Исправил N из ${fixes}, ваш пакет не тронут», где N — только выполненные и проверенные пункты; правки, которые внёс, но не проверил, назови там же: «Исправил N из ${fixes}, ещё K без проверки, ваш пакет не тронут»${tidied ? ", порядок в схеме в этот счёт не входит" : ""}; сами пункты не перечисляй`
    : gathered
      ? "«Навёл порядок в схеме, ваш пакет не тронут» и добавь, пересчитывал ли результат, а если вышло не всё, скажи, что готово и что осталось"
      : "«Навёл порядок в схеме, расчёт не запускал, ваш пакет не тронут», а если вышло не со всеми узлами, скажи, сколько названий готово и сколько осталось"

  const rows =
    ` Результат отчёта прочитай на копии${outcome ? "" : " до первой правки и"} после последней${outcome ? " правки" : ""}${gathered ? ", но раньше сборки блоков" : ""}. Сам ничего не складывай: только прочитанные значения, их же передай в totals отчёта; карточка покажет их до и после, в чате не повторяй. Таблицу «Было» и «Стало» по строкам отчёта дай сразу после этой строки, только если изменившихся строк больше, чем вошло в totals.`

  prompt.push(
    `Итог по каждому findingId сдай через ${packageFixReportTool}: карточка покажет его по пунктам. В чате напиши одной строкой ${told}.${fixes ? rows : ""}`,
  )

  return {
    plan: { ...plan, selected: [...plan.selected], customItems: [...plan.customItems] },
    prompt: prompt.join("\n\n"),
    displayText: fixes
      ? `${outcome ? "Доделать исправления" : "Внести выбранные улучшения"} (${fixes})${tidied ? " и навести порядок в схеме" : ""}: ${plan.packageName}`
      : `Навести порядок в схеме: ${plan.packageName}`,
  }
}

export type ReviewRound = {
  promptID: string
  plan: PackageReviewPlan
  record?: PackageFixRecord
  /** The application told the agent that the numbers of this record are not of the saved copy, and no other record came since. */
  numbersOld: boolean
  /** The person wrote nothing since, so a running conversation is running this round. */
  last: boolean
  /** The agent did or said something, so the turn has a place for its result. */
  begun: boolean
  /** The names that the steps of this round gave to nodes, by GUID in lower case. */
  names: ReadonlyMap<string, string>
}

/** What is left of a conversation after an undo. */
export function kept<Message extends Pick<ReviewHistoryMessage, "id">>(messages: readonly Message[], revertID: string | undefined) {
  const end = revertID ? messages.findIndex((message) => message.id === revertID) : -1

  return end < 0 ? messages : messages.slice(0, end)
}

/** Every fix sent from a review, in order, with the result the agent handed in for it. */
export function reviewRounds(messages: readonly ReviewHistoryMessage[], reviewTurnID: string, revertID?: string) {
  const rounds: ReviewRound[] = []
  const turns = new Map<ReviewRound, ReviewHistoryMessage[]>()
  let current: ReviewRound | undefined

  for (const message of kept(messages, revertID)) {
    if (message.type === "user") {
      if (current) current.last = false
      const plan = readPackageReviewPlan(message.metadata?.[packageReviewPlanMarker])
      current = plan?.reviewTurnID === reviewTurnID ? { promptID: message.id, plan, last: true, begun: false, numbersOld: false, names: new Map() } : undefined

      if (current) rounds.push(current)
    }

    if (message.type === "synthetic" && message.metadata?.source === fixNumbersSource && current) current.numbersOld = true

    if (message.type !== "assistant" || !current || !message.content?.length) continue
    current.begun = true
    const record = fixRecord(message.content)

    if (record) Object.assign(current, { record, numbersOld: false })

    if (current.plan.selected.some((item) => item.findingId === tidySchemeFindingId))
      turns.set(current, [...(turns.get(current) ?? []), message])
  }

  for (const [round, turn] of turns) round.names = givenNames(turn)

  return rounds
}

const decodeRename = Schema.decodeUnknownOption(
  Schema.Struct({
    operation_id: Schema.String,
    target: Schema.Struct({ kind: Schema.Literal("existing"), label: Schema.String, ref: Schema.Struct({ node_id: Schema.String }) }),
  }),
)

function givenNames(turn: readonly ReviewHistoryMessage[]) {
  // SAFETY: only messages with content come here, and stepShown reads nothing but their tool parts.
  const steps = turn as Parameters<typeof stepShown>[0]

  return new Map(
    turn.flatMap((message) =>
      (message.content ?? []).flatMap((part) => {
        if (part.type !== "tool" || part.name !== "loginom_dock_node_apply" || !part.state || !("input" in part.state)) return []
        const step = Option.getOrUndefined(decodeRename(part.state.input))

        return step && stepShown(steps, step.operation_id)
          ? [[step.target.ref.node_id.toLowerCase(), step.target.label] as const]
          : []
      }),
    ),
  )
}

/** The review a fixing turn came from: by its prompt, or by its result while the prompt is not loaded. */
export function reviewOf(
  messages: readonly ReviewHistoryMessage[],
  promptID: string,
  turn: readonly { readonly content: Parts }[] = [],
) {
  const prompt = messages.find((message) => message.id === promptID && message.type === "user")

  return (
    readPackageReviewPlan(prompt?.metadata?.[packageReviewPlanMarker])?.reviewTurnID ??
    turn.map((message) => fixRecord(message.content)).findLast((record) => record !== undefined)?.reviewTurnID
  )
}

function fixRecord(content: Parts) {
  for (const part of content.toReversed()) {
    if (part.type !== "tool" || part.name !== packageFixReportTool || part.state?.status !== "completed") continue
    const record = readPackageFixRecord(part.state.metadata?.[packageFixMarker])

    if (record) return record
  }
}

type Sent = PackageReviewPlan["selected"][number]

export type ReviewOutcome = {
  /** Every finding ever sent, once, with its latest result; without one the agent did not say. */
  items: { item: Sent; status?: PackageFixRecord["items"][number]["status"]; text?: string; before?: string; after?: string }[]
  /** «Исправил N из M» is about the findings. The offer to tidy the diagram has a line of its own. */
  fixed: number
  /** Findings changed in the copy without a look at the result: they are there, although not among the fixed. */
  unchecked: number
  total: number
  /**
   * The main numbers of the result, as the package gave them and as the copy does now. The latest round that changed the
   * copy counts: it names them, or it says in `totalsMissing` why nobody calculated them, or it has neither.
   */
  totals?: PackageFixRecord["totals"]
  totalsMissing?: string
  /** What the application knows beside that reason: which nodes were read before the changes, and whether after them too. */
  totalsRead?: PackageFixRecord["totalsRead"]
  /** The report had numbers, and they are of another state of the copy than the saved one. */
  totalsOld: boolean
  /** What the nodes of the offer are called now, by GUID in lower case. */
  names: ReadonlyMap<string, string>
  /** Whether the agent handed in the latest round's result. */
  reported: boolean
}

/** Whether another round could still do it. A name or a block that Loginom refuses is told once and does not come back. */
export const unfinished = ({ item, status }: ReviewOutcome["items"][number]) =>
  status !== "fixed" && !(status === "failed" && isOffer(item.findingId))

export function reviewOutcome(rounds: readonly ReviewRound[]): ReviewOutcome {
  const items = new Map<string, ReviewOutcome["items"][number]>()

  for (const { plan, record } of rounds)
    for (const item of plan.selected) {
      const result = record?.items.find((entry) => entry.findingId === item.findingId)
      items.set(item.findingId, { item, status: result?.status, text: result?.text, before: result?.before, after: result?.after })
    }

  const all = [...items.values()]
  const findings = all.filter((entry) => !isOffer(entry.item.findingId))

  // A round that changed something counts without numbers too: those of an earlier one are old after it.
  const numbered = rounds.flatMap(({ record, numbersOld }) =>
    record && (record.totals || record.totalsMissing || changedFindings(record.items).length) ? [{ ...record, numbersOld }] : [])

  const latest = numbered.at(-1)
  const totalsOld = !!latest?.totals?.length && latest.numbersOld

  /** The first round that had this number read it before anything was changed. */
  const first = (name: string) => numbered.flatMap((record) => record.totals ?? []).find((total) => total.name === name)

  return {
    items: all,
    totals: totalsOld ? undefined : latest?.totals?.map((total) => {
      const { before, beforeBy } = first(total.name) ?? total

      return { ...total, before, beforeBy }
    }),
    totalsMissing: latest?.totalsMissing,
    totalsRead: latest?.totalsRead,
    totalsOld,
    fixed: findings.filter((entry) => entry.status === "fixed").length,
    unchecked: findings.filter((entry) => entry.status === "unchecked").length,
    total: findings.length,
    names: new Map(rounds.flatMap((round) => [...round.names])),
    reported: rounds.at(-1)?.record !== undefined,
  }
}

/** Edits of this package that the agent left in the copy without checking them, by the title the person knows. */
export function uncheckedEdits(messages: readonly ReviewHistoryMessage[], packagePath: string, revertID?: string) {
  const titles = new Map<string, string>()
  const open = new Map<string, string>()

  for (const message of kept(messages, revertID)) {
    if (message.type === "user")
      for (const item of readPackageReviewPlan(message.metadata?.[packageReviewPlanMarker])?.selected ?? [])
        titles.set(item.findingId, item.title)
    const record = message.type === "assistant" && message.content ? fixRecord(message.content) : undefined

    if (!record || !samePackage(record.packagePath, packagePath)) continue

    for (const item of record.items)
      if (item.status === "unchecked" && !isOffer(item.findingId)) open.set(item.findingId, titles.get(item.findingId) ?? item.text)
      else open.delete(item.findingId)
  }

  return [...open.values()]
}

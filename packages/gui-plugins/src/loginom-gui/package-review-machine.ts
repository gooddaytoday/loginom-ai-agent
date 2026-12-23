import {
  packageReviewMarker,
  packageReviewPlanMarker,
  packageReviewReportTool,
  readPackageReviewPlan,
  readPackageReviewReport,
  type PackageReviewFinding,
  type PackageReviewPlan,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import type { SessionMessageInfo, SessionMessageUser } from "@opencode/client/promise"
import { uploadName } from "./import-source-label"

type Finding = typeof PackageReviewFinding.Type
type Approach = Finding["approaches"][number]
type FindingSelection = { approachId: string; note: string }
type ReviewHistoryMessage = Pick<SessionMessageInfo, "id" | "type"> & Pick<SessionMessageUser, "metadata">

export type ReviewSelectionState = {
  selected: Record<string, FindingSelection>
  answered: Record<string, true>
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

/** The card's top line. `priced: false` means that numbers could change and nobody has calculated how much. */
export function reviewHeadline(report: PackageReviewReport) {
  const errors = report.findings.filter((finding) => finding.confirmed).length
  if (!report.findings.length) return { kind: "clean" as const, priced: true }
  if (report.impact && errors) return { kind: "impact" as const, text: report.impact, priced: true }
  const priced = !report.findings.some(
    (finding) => findingGroup(finding) === "total" || (finding.kind === "decision" && findingGroup(finding) !== "reading"),
  )
  if (errors) return { kind: "errors" as const, count: errors, priced }
  return { kind: "findings" as const, count: report.findings.length, priced }
}

// Owner decision base-skills-set: one «Исправить» button. Fixes and decisions start with their recommended approach,
// notes are never selected, and a finding whose answer is «leave as is» is not part of the fix.
export function initialReviewSelectionState(report?: PackageReviewReport): ReviewSelectionState {
  return {
    selected: Object.fromEntries(
      (report?.findings ?? []).flatMap((finding) => {
        const approach = finding.approaches.find((item) => item.recommended) ?? finding.approaches[0]
        if (finding.kind === "note" || !approach || keeps(approach)) return []
        return [[finding.id, { approachId: approach.id, note: "" }] as const]
      }),
    ),
    answered: {},
    submission: { kind: "idle" },
  }
}

/** Reports saved before `keep` name the answer that changes nothing in its label. */
export function keeps(approach: Approach) {
  return approach.keep ?? /^(оставить как есть|leave (it )?as is)/i.test(approach.label)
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
  if (finding.kind === "note") return state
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
  return { ...decideForMe(state, finding), selected }
}

/** «Решите сами»: the recommended answer the finding already has stays, and the next question comes. */
export function decideForMe(state: ReviewSelectionState, finding: Finding): ReviewSelectionState {
  return { ...state, answered: { ...state.answered, [finding.id]: true } }
}

export function askAgain(state: ReviewSelectionState): ReviewSelectionState {
  return { ...state, answered: {} }
}

/** The one question on screen. Only decisions that can change numbers are asked; the rest keep their default. */
export function reviewQuestion(report: PackageReviewReport, state: ReviewSelectionState) {
  const questions = report.findings.filter(
    (finding) => finding.kind === "decision" && findingGroup(finding) !== "reading",
  )
  const index = questions.findIndex((finding) => !Object.hasOwn(state.answered, finding.id))
  const finding = questions[index]
  return finding && { finding, index: index + 1, total: questions.length }
}

/** How many findings the fix leaves as they are: notes, «leave as is» and what the person took out. */
export function reviewLeft(report: PackageReviewReport, fixing: number) {
  return Math.max(0, report.findings.length - fixing)
}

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

export function reviewGroups(report: PackageReviewReport) {
  return (["total", "future", "reading"] as const).flatMap((id) => {
    const findings = report.findings.filter((finding) => findingGroup(finding) === id)
    return findings.length ? [{ id, findings }] : []
  })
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

export function buildReviewSubmission(report: PackageReviewReport, turnID: string, state: ReviewSelectionState) {
  const selected = report.findings.flatMap<PackageReviewPlan["selected"][number]>((finding) => {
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
  })
}

export function formatReviewSubmission(report: PackageReviewReport, plan: PackageReviewPlan) {
  const prompt = [
    `Внеси выбранные улучшения в пакет «${plan.packageName}» по пути «${plan.packagePath}».`,
    "Активируй навык workflow-refactor и работай на рабочей копии пакета. Решение о сохранении, замене или отмене оставь аналитику.",
    "Режим «Все выбранные подряд»: выполни все пункты последовательно за один ход и проверь результат каждого.",
    "Выбор в карточке — согласие аналитика на эти действия в рабочей копии, включая удаление и замену узлов: выполняй их и не переспрашивай. Отдельно спрашивай только о выгрузках и о замене исходного пакета.",
  ]

  if (report.exportsPresent.length) {
    const exports = report.exportsPresent.map((node) => node.label).join(", ")
    prompt.push(`Узлы выгрузки: ${exports}. Перед их запуском запроси отдельное разрешение.`)
  }

  if (plan.selected.length) {
    const findings = plan.selected.map((item, index) => {
      const finding = report.findings.find((finding) => finding.id === item.findingId)
      const nodes = finding?.nodes.map((node) => (node.module ? `${node.module} → ${node.label}` : node.label))
      const approach = finding?.approaches.find((approach) => approach.id === item.approachId)
      const approachLabel = item.approachLabel ?? item.approachId
      const lines = [`${index + 1}. ${item.title}`]

      if (nodes?.length) lines.push(`   Узлы: ${nodes.join(", ")}.`)
      const approachTitle = finding?.kind === "decision" ? "Решение аналитика" : "Подход"
      if (approachLabel) lines.push(`   ${approachTitle}: ${approachLabel}${approach ? ` — ${approach.description}` : ""}`)
      if (item.note) {
        const noteLabel = item.customMode
          ? "Свой вариант пользователя (имеет приоритет над подходами из отчёта)"
          : "Уточнение пользователя (имеет приоритет над выбранным подходом)"
        lines.push(`   ${noteLabel}: ${item.note}`)
      }

      return lines.join("\n")
    })
    prompt.push(`Выбранные замечания из проверки:\n${findings.join("\n")}`)
  }

  if (plan.customItems.length) {
    const items = plan.customItems.map((text, index) => `${plan.selected.length + index + 1}. ${text}`)
    prompt.push(`Свои улучшения пользователя:\n${items.join("\n")}`)
  }

  prompt.push(
    `До списка напиши одной строкой: «Исправил N из ${plan.selected.length + plan.customItems.length}, ваш пакет не тронут», где N — только выполненные и проверенные пункты. Каждый остальной назови с причиной. Результат отчёта прочитай на копии до первой правки и после последней; если числа изменились, сразу после этой строки дай таблицу «Было» и «Стало» по строкам отчёта. Ничего ради неё не складывай и не пересчитывай: только прочитанные значения.`,
  )

  return {
    plan: { ...plan, selected: [...plan.selected], customItems: [...plan.customItems] },
    prompt: prompt.join("\n\n"),
    displayText: `Внести выбранные улучшения (${plan.selected.length + plan.customItems.length}): ${plan.packageName}`,
  }
}

export function findSubmittedPlan(messages: readonly ReviewHistoryMessage[], reviewTurnID: string) {
  const start = messages.findIndex((message) => message.type === "assistant" && message.id === reviewTurnID)
  if (start < 0) return

  for (const message of messages.slice(start + 1)) {
    if (message.type !== "user") continue

    const plan = readPackageReviewPlan(message.metadata?.[packageReviewPlanMarker])
    if (plan?.reviewTurnID === reviewTurnID) return plan
  }
}

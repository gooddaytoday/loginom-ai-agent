import {
  packageReviewPlanMarker,
  readPackageReviewPlan,
  type PackageReviewExecutionMode,
  type PackageReviewFinding,
  type PackageReviewPlan,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import type { SessionMessageInfo, SessionMessageUser } from "@opencode/client/promise"

type Finding = typeof PackageReviewFinding.Type
type ExecutionMode = typeof PackageReviewExecutionMode.Type
type FindingSelection = { approachId: string | "custom"; note: string; customMode?: false }
type ReviewHistoryMessage = Pick<SessionMessageInfo, "id" | "type"> & Pick<SessionMessageUser, "metadata">

export type ReviewSelectionState = {
  selected: Record<string, FindingSelection>
  customItems: { id: string; text: string }[]
  mode: ExecutionMode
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
// notes are never selectable, and all selected items run in a row.
export function initialReviewSelectionState(report?: PackageReviewReport): ReviewSelectionState {
  const state: ReviewSelectionState = { selected: {}, customItems: [], mode: "batch", submission: { kind: "idle" } }
  return report ? selectAllFindings(state, report) : state
}

export function getFindingSelection(state: ReviewSelectionState, findingId: string) {
  return Object.hasOwn(state.selected, findingId) ? state.selected[findingId] : undefined
}

export function isCustomFindingSelection(selection: FindingSelection | undefined) {
  return selection?.approachId === "custom" && selection.customMode !== false
}

export function toggleFinding(state: ReviewSelectionState, finding: Finding): ReviewSelectionState {
  if (finding.kind === "note") return state
  if (!getFindingSelection(state, finding.id))
    return { ...state, selected: { ...state.selected, [finding.id]: defaultSelection(finding) } }

  const selected = { ...state.selected }
  delete selected[finding.id]
  return { ...state, selected }
}

export function selectErrorFindings(state: ReviewSelectionState, report: PackageReviewReport): ReviewSelectionState {
  return selectFindings(state, report.findings.filter((finding) => finding.category === "error"))
}

export function selectAllFindings(state: ReviewSelectionState, report: PackageReviewReport): ReviewSelectionState {
  return selectFindings(state, report.findings)
}

export function clearAllSelections(state: ReviewSelectionState): ReviewSelectionState {
  return { ...state, selected: {} }
}

export function setFindingApproach(
  state: ReviewSelectionState,
  findingId: string,
  approachId: string | "custom",
  customMode?: false,
) {
  return updateFinding(state, findingId, (selection) => findingSelection(approachId, selection.note, customMode))
}

export function setFindingNote(state: ReviewSelectionState, findingId: string, note: string) {
  return updateFinding(state, findingId, (selection) => ({ ...selection, note }))
}

export function addCustomItem(state: ReviewSelectionState, id: string): ReviewSelectionState {
  return { ...state, customItems: [...state.customItems, { id, text: "" }] }
}

export function updateCustomItem(state: ReviewSelectionState, id: string, text: string): ReviewSelectionState {
  return { ...state, customItems: state.customItems.map((item) => item.id === id ? { ...item, text } : item) }
}

export function removeCustomItem(state: ReviewSelectionState, id: string): ReviewSelectionState {
  return { ...state, customItems: state.customItems.filter((item) => item.id !== id) }
}

export function setExecutionMode(state: ReviewSelectionState, mode: ExecutionMode): ReviewSelectionState {
  return { ...state, mode }
}

export function selectedCount(state: ReviewSelectionState) {
  return Object.keys(state.selected).length + nonEmptyCustomItems(state).length
}

export function canSubmitSelection(state: ReviewSelectionState) {
  return (
    selectedCount(state) > 0 &&
    Object.values(state.selected).every((item) => !isCustomFindingSelection(item) || item.note.trim().length > 0)
  )
}

export function buildReviewSubmission(report: PackageReviewReport, turnID: string, state: ReviewSelectionState) {
  const selected = report.findings.flatMap<PackageReviewPlan["selected"][number]>((finding) => {
    const selection = getFindingSelection(state, finding.id)
    if (!selection) return []

    const note = selection.note.trim()
    const item = { findingId: finding.id, title: finding.title, ...(note && { note }) }
    if (isCustomFindingSelection(selection)) return [{ ...item, customMode: true }]

    const approach = finding.approaches.find((approach) => approach.id === selection.approachId)
    return [{ ...item, approachId: selection.approachId, ...(approach && { approachLabel: approach.label }) }]
  })

  return formatReviewSubmission(report, {
    version: 1,
    reviewTurnID: turnID,
    packagePath: report.packagePath,
    packageName: report.packageName,
    mode: state.mode,
    selected,
    customItems: nonEmptyCustomItems(state),
  })
}

export function formatReviewSubmission(report: PackageReviewReport, plan: PackageReviewPlan) {
  const prompt = [
    `Внеси выбранные улучшения в пакет «${plan.packageName}» по пути «${plan.packagePath}».`,
    "Активируй навык workflow-refactor и работай на рабочей копии пакета. Решение о сохранении, замене или отмене оставь аналитику.",
    plan.mode === "stepwise"
      ? "Режим «Пошагово»: выполни и проверь только следующий пункт, затем остановись и дождись команды «Дальше»."
      : "Режим «Все выбранные подряд»: выполни все пункты последовательно за один ход и проверь результат каждого.",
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

function defaultSelection(finding: Finding): FindingSelection {
  const approach = finding.approaches.find((approach) => approach.recommended) ?? finding.approaches[0]

  return approach ? findingSelection(approach.id, "", false) : findingSelection("custom", "")
}

function findingSelection(approachId: string, note: string, customMode?: false): FindingSelection {
  return {
    approachId,
    note,
    // A reported approach can itself have the ID used for the analyst's own variant.
    ...(approachId === "custom" && customMode === false && { customMode }),
  }
}

function selectFindings(state: ReviewSelectionState, findings: readonly Finding[]): ReviewSelectionState {
  const defaults = Object.fromEntries(findings.filter((finding) => finding.kind !== "note").map((finding) => [finding.id, defaultSelection(finding)] as const))
  return { ...state, selected: { ...defaults, ...state.selected } }
}

function updateFinding(
  state: ReviewSelectionState,
  findingId: string,
  update: (selection: FindingSelection) => FindingSelection,
): ReviewSelectionState {
  const selection = getFindingSelection(state, findingId)
  if (!selection) return state

  return { ...state, selected: { ...state.selected, [findingId]: update(selection) } }
}

function nonEmptyCustomItems(state: ReviewSelectionState) {
  return state.customItems.map((item) => item.text.trim()).filter(Boolean)
}

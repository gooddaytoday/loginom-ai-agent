// The form of a plan, for the server and for clients. The `plan` agent answers with ordinary Markdown, readable without
// a card, in an export and in an older client:
//
//   ## План: продажи по магазинам        («Plan:» when the answer is in another language)
//   ### На входе
//   - Продажи.csv, 1 240 строк.
//   ### Шаги сценария
//   1. Загрузить файл и исправить тип даты.
//   ### Нужно решить
//   - Считать ли магазин «Склад»?
//
// The title and one section with a numbered list make a plan. The names, the number and the order of the sections are
// free, so a client shows each as it came. Any other answer is not a plan and stays a text.
export type PlanSection = {
  readonly title: string
  /** Markdown under the heading. */
  readonly text: string
}
export type Plan = {
  /** Without «План:». */
  readonly title: string
  /** Markdown before the title and between the title and the first section; usually empty. */
  readonly before: string
  readonly intro: string
  readonly sections: readonly PlanSection[]
  /** The first numbered list: each step's first line, as Markdown. */
  readonly steps: readonly string[]
}

const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*$/
const named = /^(?:план|plan)\s*:\s*(\S.*)$/i
const step = /^ {0,3}\d+[.)]\s+(\S.*)$/

export function readPlan(answer: string): Plan | undefined {
  let title: string | undefined
  let fenced = false
  const before: string[] = []
  const intro: string[] = []
  const sections: { title: string; lines: string[]; steps: string[] }[] = []
  for (const line of answer.split(/\r?\n/)) {
    const fence = /^ {0,3}(?:```|~~~)/.test(line)
    if (fence) fenced = !fenced
    const head = fence || fenced ? undefined : heading.exec(line)?.[1]
    if (title === undefined) {
      title = head === undefined ? undefined : named.exec(head)?.[1]
      if (title === undefined) before.push(line)
      continue
    }
    if (head !== undefined) {
      sections.push({ title: head, lines: [], steps: [] })
      continue
    }
    const section = sections.at(-1)
    if (!section) {
      intro.push(line)
      continue
    }
    section.lines.push(line)
    const item = fence || fenced ? undefined : step.exec(line)?.[1]
    if (item) section.steps.push(item.trim())
  }
  const steps = sections.find((section) => section.steps.length > 0)?.steps
  if (title === undefined || !steps) return
  const text = (lines: string[]) => lines.join("\n").trim()
  return {
    title,
    before: text(before),
    intro: text(intro),
    sections: sections.map((section) => ({ title: section.title, text: text(section.lines) })),
    steps,
  }
}

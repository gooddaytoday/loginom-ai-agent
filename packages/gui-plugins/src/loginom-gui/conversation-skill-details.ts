import type { ConversationSkillDraft } from "@loginom-ai-agent/loginom-agent/conversation-skill"

// Bare paths use single-word components, with the standard Program Files directories spelled out.
const unquotedWindowsPath = /(?:[a-z]:[\\/]|\\\\)(?:(?:Program Files(?: \(x86\))?|[\p{L}\p{N}_.~-]+)[\\/])*(?:Program Files(?: \(x86\))?|[\p{L}\p{N}_.~-]*[\p{L}\p{N}_~-])(?![\p{L}\p{N}_~\\/-]|\.[\p{L}\p{N}_~-])/giu

// Treat a possible continuation as one protected range unless a conjunction starts the next instruction.
const ambiguousWindowsTail = /^[ \t]+(?!(?:and|or|then|и|или|затем)[ \t])[\p{L}\p{N}_.~(][\\/\p{L}\p{N}_.~() -]*/iu

const detailPatterns = [
  /(?:пароль|password|token|ключ)[ \t]*[:=][ \t]*(?:«[^»\n]+»|"[^"\n]+"|`[^`\n]+`|[^\s,;»"`]+)/giu,
  /(?:[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gu,
  /(?<=[«"`])(?:[a-z]:[\\/]|\\\\|~?\/)[^»"`\n]+(?=[»"`])/giu,
  unquotedWindowsPath,
  /~?\/(?:[\p{L}\p{N}_.~-]+\/)*[\p{L}\p{N}_.~-]+/giu,
  /(?<=[«"`])[^»"`\n]+\.(?:lgp|csv|tsv|xlsx?|txt|json|pdf|docx?)(?=[»"`])/giu,
  /[\p{L}\p{N}_.-]+\.(?:lgp|csv|tsv|xlsx?|txt|json|pdf|docx?)\b/giu,
  /[А-ЯЁ][а-яё-]+ (?:[А-ЯЁ]\.[ \t]?[А-ЯЁ]\.|[А-ЯЁ]\.)/gu,
  /[А-ЯЁ]\.[ \t]?[А-ЯЁ]\. +[А-ЯЁ][а-яё-]+/gu,
  /[А-ЯЁ][а-яё-]+ +[А-ЯЁ][а-яё-]+ +[А-ЯЁ][а-яё-]+(?:вич|вна|ична)(?![а-яё])/gu,
  /[А-ЯЁ][а-яё-]+ +[А-ЯЁ][а-яё-]+(?:вич|вна|ична) +[А-ЯЁ][а-яё-]+/gu,
]

const fields = ["name", "description", "instructions"] as const

export type SkillDetail = { field: (typeof fields)[number]; start: number; end: number; text: string }

export function sensitiveDetails(draft: ConversationSkillDraft): SkillDetail[] {
  return fields.flatMap((field) => {
    const text = draft[field]
    const found: SkillDetail[] = []
    const covered: Pick<SkillDetail, "start" | "end">[] = []

    for (const pattern of detailPatterns) {
      for (const match of text.matchAll(pattern)) {
        const start = match.index
        const end = start + match[0].length
        const tail = pattern === unquotedWindowsPath ? ambiguousWindowsTail.exec(text.slice(end))?.[0] : undefined
        const spanEnd = end + (tail?.length ?? 0)

        if (covered.some((range) => start < range.end && range.start < spanEnd)) continue

        covered.push({ start, end: spanEnd })

        if (!tail) found.push({ field, start, end, text: match[0] })
      }
    }

    return found.sort((left, right) => left.start - right.start)
  })
}

export function removeSkillDetail(draft: ConversationSkillDraft, detail: SkillDetail): ConversationSkillDraft {
  const { field, start, end } = detail
  const text = draft[field]

  if (text.slice(start, end) !== detail.text) return draft

  const lineStart = text.lastIndexOf("\n", start - 1) + 1
  const newline = text.indexOf("\n", end)
  const lineEnd = newline < 0 ? text.length : newline - Number(text[newline - 1] === "\r")
  const before = text.slice(lineStart, start)
  const after = text.slice(end, lineEnd)
  const openingQuote = before.at(-1)
  const closingQuote = after[0]

  const quoted =
    (openingQuote === "«" && closingQuote === "»") ||
    ((openingQuote === '"' || openingQuote === "`") && openingQuote === closingQuote)

  const prefix = (quoted ? before.slice(0, -1) : before).replace(
    /(^|[ \t])(?:в|во|на|из|у|к|с|для|от|at|from|in|to)[ \t]+$/iu,
    "$1",
  )

  const suffix = quoted ? after.slice(1) : after
  const left = prefix.trimEnd()
  const right = suffix.trimStart()
  const gap = left && right && !/^[.,;:!?)]/u.test(right) && (left !== prefix || right !== suffix) ? " " : ""
  const line = right === "." && left.endsWith(":") ? left.slice(0, -1) + right : (left || prefix) + gap + right
  const preceding = text.slice(0, lineStart)

  if (!/[\p{L}\p{N}]/u.test(line))
    return {
      ...draft,
      [field]: newline < 0 ? preceding.replace(/(?:\r?\n[ \t]*)+$/u, "") : preceding + text.slice(newline + 1),
    }

  return { ...draft, [field]: preceding + line + text.slice(lineEnd) }
}

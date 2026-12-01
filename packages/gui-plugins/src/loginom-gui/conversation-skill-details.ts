import type { ConversationSkillDraft } from "@loginom-ai-agent/loginom-agent/conversation-skill"

const detailPatterns = [
  /(?:пароль|password|token|ключ)[ \t]*[:=][ \t]*(?:«[^»\n]+»|"[^"\n]+"|`[^`\n]+`|[^\s,;»"`]+)/giu,
  /(?:[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gu,
  /(?<=[«"`])(?:[a-z]:[\\/]|\\\\|~?\/)[^»"`\n]+(?=[»"`])/giu,
  /(?:[a-z]:[\\/]|\\\\|~?\/)(?:[\p{L}\p{N}_.~-]+[\\/])*[\p{L}\p{N}_.~-]+/giu,
  /(?<=[«"`])[^»"`\n]+\.(?:lgp|csv|tsv|xlsx?|txt|json|pdf|docx?)(?=[»"`])/giu,
  /[\p{L}\p{N}_.-]+\.(?:lgp|csv|tsv|xlsx?|txt|json|pdf|docx?)\b/giu,
  /[А-ЯЁ][а-яё-]+ (?:[А-ЯЁ]\.[ \t]?[А-ЯЁ]\.|[А-ЯЁ]\.)/gu,
  /[А-ЯЁ]\.[ \t]?[А-ЯЁ]\. +[А-ЯЁ][а-яё-]+/gu,
  /[А-ЯЁ][а-яё-]+ +[А-ЯЁ][а-яё-]+ +[А-ЯЁ][а-яё-]+(?:вич|вна|ична)(?![а-яё])/gu,
  /[А-ЯЁ][а-яё-]+ +[А-ЯЁ][а-яё-]+(?:вич|вна|ична) +[А-ЯЁ][а-яё-]+/gu,
]

export function sensitiveDetails(draft: ConversationSkillDraft) {
  const text = [draft.name, draft.description, draft.instructions].join("\n")
  const found: { detail: string; start: number; end: number }[] = []

  for (const pattern of detailPatterns) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length

      if (!found.some((item) => start >= item.start && end <= item.end)) found.push({ detail: match[0], start, end })
    }
  }

  return [...new Set(found.map((item) => item.detail))]
}

export function removeSkillDetail(draft: ConversationSkillDraft, detail: string): ConversationSkillDraft {
  const fragment = RegExp.escape(detail)
  const quoted = `(?:«${fragment}»|"${fragment}"|\`${fragment}\`|${fragment})`
  const pattern = new RegExp(`(?:(?<=\\s|^)(?:в|во|на|из|у|к|с|для|от|at|from|in|to) +)?${quoted}`, "gu")

  const cut = (text: string) =>
    text.split("\n").flatMap((line) => {
      if (!line.includes(detail)) return [line]

      const body = line.trimStart()
      const result = body.replace(pattern, "").replace(/ {2,}/g, " ").replace(/ +([.,;:!?])/g, "$1").trim()

      if (!/[\p{L}\p{N}]/u.test(result) || /^[^:]+:[. ]*$/.test(result)) return []

      return [line.slice(0, line.length - body.length) + result]
    }).join("\n").trim()

  return { name: cut(draft.name), description: cut(draft.description), instructions: cut(draft.instructions) }
}

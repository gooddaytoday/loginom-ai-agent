import type { LoginomMetadata } from "./loginom-metadata"

const caption = (text: string) => {
  const clean = text
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .replaceAll("«", "‹")
    .replaceAll("»", "›")
    .trim()
  const chars = Array.from(clean)
  return `«${chars.length > 30 ? chars.slice(0, 29).join("") + "…" : clean}»`
}

export function manualEditNotice(report: LoginomMetadata["manualEdits"]) {
  if (!report) return
  const { edits, omitted } = report
  const phrases = edits.slice(0, 3).map((edit) => {
    switch (edit.kind) {
      case "node_added":
        return `добавили ${caption(edit.node.label)}`
      case "node_removed":
        return `удалили ${caption(edit.node.label)}`
      case "node_renamed":
        return `переименовали ${caption(edit.from)} → ${caption(edit.to)}`
      case "node_moved":
        return `переместили ${caption(edit.label)}`
      case "link_added":
        return `добавили связь ${caption(edit.sourceLabel)} → ${caption(edit.targetLabel)}`
      case "link_removed":
        return `удалили связь ${caption(edit.sourceLabel)} → ${caption(edit.targetLabel)}`
    }
  })
  const remaining = edits.length - phrases.length + omitted
  if (remaining) phrases.push(`ещё ${remaining}`)
  if (phrases.length) return `Учёл ваши правки в Loginom: ${phrases.join(", ")}.`
}

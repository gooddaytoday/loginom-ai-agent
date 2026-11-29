import { ManualEdits } from "@loginom-ai-agent/loginom-host/manual-edits"
import { Schema } from "effect"

const decode = Schema.decodeUnknownOption(Schema.Struct({ manualEdits: Schema.Struct({ edits: ManualEdits, omitted: Schema.Int }) }))
const caption = (text: string) => {
  const clean = text
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .replaceAll("«", "‹")
    .replaceAll("»", "›")
    .trim()
  const chars = Array.from(clean)
  return `«${chars.length > 30 ? chars.slice(0, 29).join("") + "…" : clean}»`
}

export function manualEditNotice(value: unknown) {
  const result = decode(value)
  if (result._tag === "None") return
  const { edits: manualEdits, omitted } = result.value.manualEdits
  if (!manualEdits.length) return
  const phrases = manualEdits.slice(0, 3).map((edit) => {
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
  const remaining = manualEdits.length - phrases.length + omitted
  if (remaining > 0) phrases.push(`ещё ${remaining}`)
  return `Учёл ваши правки в Loginom: ${phrases.join(", ")}.`
}

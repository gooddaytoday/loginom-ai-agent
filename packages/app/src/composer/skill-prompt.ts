import { Skill } from "@opencode/schema/skill"
import type { ComposerDelivery } from "./adapter"
import { appendPrompt, isAttachment, promptLength } from "./prompt-parts"
import type { Prompt } from "./state"

/** The draft with a request and its skill mentions added after what the person already has in it. */
export function withSkillPrompt(
  current: Prompt,
  skills: readonly { id: string; name: string }[],
  text: string,
  line?: string,
): Prompt {
  const draft = [...skills.map((skill) => `@${skill.id}`), text].join(" ")
  // The first mention carries the short line for the whole request.
  const shown = line ? { text: line, draft } : undefined

  const request = skills.reduce<Prompt>((parts, skill, index) => {
    const content = `@${skill.id}`
    const start = promptLength(parts)
    const end = start + content.length
    const after = index === skills.length - 1 ? ` ${text}` : " "

    return [
      ...parts,
      { type: "skill", id: Skill.ID.make(skill.id), name: Skill.Name.make(skill.name), content, start, end, ...(!index && shown && { shown }) },
      { type: "text", content: after, start: end, end: end + after.length },
    ]
  }, [])

  return promptLength(current) ? appendPrompt(current, request) : [...request, ...current.filter(isAttachment)]
}

/** The short line for `text` when it is still exactly the request a skill mention was prefilled with. */
export function shownText(prompt: Prompt, text: string) {
  return prompt.flatMap((part) => (part.type === "skill" && part.shown?.draft === text.trim() ? [part.shown.text] : []))[0]
}

/** A one-click request waits for a running turn: it asks for the delivery the person's own setting does not. */
export function waitsItsTurn(working: boolean, preferred: ComposerDelivery | undefined) {
  return { alternate: working && preferred !== "queue" }
}

import { Option, Schema } from "effect"

export const skillDraftTool = "own_skill_draft"
export const skillDraftMarker = "loginomOwnSkillDraft"

export const skillDraftPrompt =
  `Prepare a reusable Loginom skill from the work already discussed in this conversation. Call ${skillDraftTool} to present it for review. Do not run any other tools or change files or packages.`

export const skillDraftSchema = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isPattern(/\S/), Schema.isMaxLength(80)).annotate({
    description: "Short, human-readable skill title in the user's language.",
  }),
  description: Schema.NonEmptyString.check(Schema.isPattern(/\S/), Schema.isMaxLength(200)).annotate({
    description: "When the agent should apply the skill.",
  }),
  instructions: Schema.NonEmptyString.check(Schema.isPattern(/\S/)).annotate({
    description: "Reusable steps, rules and checks, in Markdown. Generalize example data and omit personal information, paths, file names and credentials.",
  }),
})

export type ConversationSkillDraft = typeof skillDraftSchema.Type

const decodeDraft = Schema.decodeUnknownOption(skillDraftSchema)

export function readSkillDraft(input: unknown) {
  return Option.getOrUndefined(decodeDraft(input))
}

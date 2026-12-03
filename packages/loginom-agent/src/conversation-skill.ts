import { Rpc } from "@opencode/plugin/rpc"
import { Option, Schema } from "effect"
import { SkillDraft } from "./own-skills-contract"

export const skillDraftTool = "own_skill_draft"
export const skillDraftMarker = "loginomOwnSkillDraft"

export const ConversationSkillRpc = Rpc.define({
  id: "loginom.conversation-skill",
  methods: {
    fork: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Schema.String })),
      output: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Schema.String })),
    },
    available: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Schema.Struct({ available: Schema.Boolean })),
    },
  },
  events: {},
})

export const skillDraftPrompt =
  `Prepare a reusable Loginom skill from the work already discussed in this conversation. Base it on the user's actual task and what worked in this conversation. Turn the relevant steps and checks into instructions for similar tasks. Write all fields in the user's language. Call ${skillDraftTool} to present it for review. Do not run any other tools or change files or packages.`

export const skillDraftSchema = Schema.Struct({
  name: SkillDraft.fields.name.check(Schema.isPattern(/\S/)).annotate({
    description: "Short, human-readable skill title in the user's language.",
  }),
  description: SkillDraft.fields.description.check(Schema.isPattern(/\S/)).annotate({
    description: "When the agent should apply the skill.",
  }),
  instructions: SkillDraft.fields.instructions.check(Schema.isPattern(/\S/)).annotate({
    description: "Reusable steps, rules and checks, in Markdown. Generalize example data and omit personal information, paths, file names and credentials.",
  }),
})

export type ConversationSkillDraft = typeof skillDraftSchema.Type

const decodeDraft = Schema.decodeUnknownOption(skillDraftSchema)

export function readSkillDraft(input: unknown) {
  return Option.getOrUndefined(decodeDraft(input))
}

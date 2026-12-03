import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

export const skillFileLimit = 256 * 1024
export const skillImportLimit = 1024 * 1024
export const skillFileCount = 64
export const skillNameLimit = 80
export const skillDescriptionLimit = 200

const identifier = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u))
const origin = Schema.Literals(["scratch", "file", "conversation"])
const text = Schema.String.check(Schema.isMaxLength(skillFileLimit))
const file = Schema.Struct({ path: Schema.String.check(Schema.isMaxLength(512)), text })
const fields = {
  name: Schema.String.check(Schema.isMaxLength(skillNameLimit)),
  description: Schema.String.check(Schema.isMaxLength(skillDescriptionLimit)),
  instructions: text,
}
const draft = Schema.Struct({ ...fields, files: Schema.Array(file).check(Schema.isMaxLength(skillFileCount)) })
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const use = Schema.optionalKey(Schema.Struct({ action: Schema.Literals(["enable", "try"]), accept: Schema.Boolean }))
export const SkillSaveIntent = Schema.Struct({ origin, draft, use })
const lastSave = Schema.optionalKey(Schema.Struct({ revision, use }))
const summary = {
  id: Schema.String.check(Schema.isPattern(/^(?:my|file)\.[a-f0-9]{32}$/u)),
  name: fields.name,
  description: fields.description,
  origin,
  status: Schema.Literals(["draft", "enabled", "disabled"]),
  accepted: Schema.Boolean,
}
const card = Schema.Struct({ ...summary, blocked: Schema.Boolean })
export const StoredSkills = Schema.Array(Schema.Struct({ ...draft.fields, ...summary, lastSave }))
export const SkillDraft = draft
export type SkillDraft = typeof draft.Type
export type SkillCard = typeof card.Type
export const InspectSkill = Schema.Struct({ markdown: text, files: draft.fields.files })

export function isSkillReference(path: string) {
  return (
    path.length <= 512 &&
    path.split("/").every((part) => /^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*$/u.test(part)) &&
    !/(^|\/)skill\.md$/i.test(path) &&
    /\.(?:md|txt|csv|tsv|json|ya?ml)$/i.test(path)
  )
}

const standard = Schema.toStandardSchemaV1
const refused = { blocked: standard(Schema.Undefined) }
const invalid = standard(Schema.Undefined)

export const OwnSkillsRpc = Rpc.define({
  id: "loginom.own-skills",
  methods: {
    list: {
      input: standard(Schema.Struct({})),
      output: standard(
        Schema.Struct({
          skills: Schema.Array(card),
          importAvailable: Schema.Boolean,
          scratchAvailable: Schema.Boolean,
        }),
      ),
    },
    inspect: { input: standard(InspectSkill), output: standard(draft), errors: { ...refused, invalid } },
    create: {
      input: standard(
        Schema.Struct({
          request: identifier,
          revision: Schema.optionalKey(revision),
          ...SkillSaveIntent.fields,
        }),
      ),
      output: standard(card),
      errors: { ...refused, invalid, consent: standard(Schema.Undefined), stale: standard(Schema.Undefined) },
    },
    use: {
      input: standard(
        Schema.Struct({
          id: Schema.String,
          action: Schema.Literals(["enable", "disable", "try"]),
          accept: Schema.Boolean,
        }),
      ),
      output: standard(card),
      errors: { ...refused, missing: standard(Schema.Undefined), consent: standard(Schema.Undefined) },
    },
  },
  events: {},
})

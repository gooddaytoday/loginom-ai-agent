import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

export const skillFileLimit = 256 * 1024
export const skillImportLimit = 1024 * 1024
export const skillFileCount = 64
export const skillNameLimit = 80
export const skillDescriptionLimit = 200
export const skillMarkdownLimit = 39_000
export const skillArchiveLimit = skillImportLimit + 256 * 1024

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
const version = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const snapshot = Schema.Struct({ ...card.fields, draft, version })
const action = Schema.Literals(["enable", "disable", "try"])
const skillUse = Schema.Struct({ action, accept: Schema.Boolean })
const target = { id: summary.id, version }
const exportLocation = Schema.Union([
  Schema.Struct({ part: Schema.Literals(["name", "description", "instructions"]) }),
  Schema.Struct({
    part: Schema.Literal("reference"),
    number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: skillFileCount })),
  }),
])
const exportFindings = Schema.Array(exportLocation).check(Schema.isMaxLength(skillFileCount + 3))
export const StoredSkills = Schema.Array(Schema.Struct({ ...draft.fields, ...summary, lastSave }))
export const SkillDraft = draft
export type SkillDraft = typeof draft.Type
export type SkillCard = typeof card.Type
export type SkillSnapshot = typeof snapshot.Type
export type SkillExportLocation = typeof exportLocation.Type
export const SensitiveSkillExport = Schema.is(
  Schema.Struct({
    type: Schema.Literal("sensitive"),
    data: Schema.Struct({ locations: exportFindings }),
  }),
)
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
const missing = standard(Schema.Undefined)
const stale = standard(Schema.Undefined)
const consent = standard(Schema.Undefined)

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
          exportAvailable: Schema.optionalKey(Schema.Boolean),
        }),
      ),
    },
    inspect: { input: standard(InspectSkill), output: standard(draft), errors: { ...refused, invalid } },
    inspectArchive: {
      input: standard(
        Schema.Struct({
          content: Schema.String.check(Schema.isMaxLength(Math.ceil(skillArchiveLimit / 3) * 4)),
        }),
      ),
      output: standard(draft),
      errors: { ...refused, invalid },
    },
    create: {
      input: standard(
        Schema.Struct({
          request: identifier,
          revision: Schema.optionalKey(revision),
          ...SkillSaveIntent.fields,
        }),
      ),
      output: standard(card),
      errors: { ...refused, invalid, consent, stale },
    },
    read: {
      input: standard(Schema.Struct({ id: summary.id })),
      output: standard(snapshot),
      errors: { missing },
    },
    update: {
      input: standard(
        Schema.Struct({
          ...target,
          ...fields,
          files: Schema.optionalKey(draft.fields.files),
          use: Schema.optionalKey(skillUse),
        }),
      ),
      output: standard(card),
      errors: { ...refused, invalid, missing, stale, consent },
    },
    remove: {
      input: standard(Schema.Struct({ id: summary.id })),
      output: standard(Schema.Struct({})),
    },
    export: {
      input: standard(Schema.Struct({ id: summary.id })),
      output: standard(Schema.Struct({ name: fields.name, content: Schema.String, version })),
      errors: { ...refused, invalid, missing, sensitive: standard(Schema.Struct({ locations: exportFindings })) },
    },
    use: {
      input: standard(
        Schema.Struct({
          id: Schema.String,
          ...skillUse.fields,
        }),
      ),
      output: standard(card),
      errors: { ...refused, missing, consent },
    },
  },
  events: {},
})

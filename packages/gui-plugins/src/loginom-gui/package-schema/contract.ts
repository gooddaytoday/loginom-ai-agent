import { StoredPackage, StoredPackageSchemaErrors } from "@loginom-ai-agent/loginom-host/package-folder"
import { graph, SavedPackageSnapshot } from "@loginom-ai-agent/loginom-host/saved-package-schema"
import { Rpc } from "@opencode/schema/rpc"
import { Option, Schema } from "effect"

export type { Graph, Node, Port, Workflow } from "@loginom-ai-agent/loginom-host/saved-package-schema"

export type Endpoint = typeof graph.fields.links.Type[number]["source"]

const WorkflowTarget = Schema.Struct({ document_id: Schema.NonEmptyString, workflow_id: Schema.NonEmptyString })

const StepNode = Schema.Struct({
  ...WorkflowTarget.fields,
  node_id: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.NonEmptyString),
})

export type StepNode = typeof StepNode.Type

const readFeedStepNode = Schema.decodeUnknownOption(Schema.Struct({ stepNode: StepNode }))

const readLegacyStepNode = Schema.decodeUnknownOption(StepNode)

export function readStepNode(metadata: { loginom?: unknown; loginomNode?: unknown }) {
  return Option.map(readFeedStepNode(metadata.loginom), ({ stepNode }) => stepNode).pipe(
    Option.orElse(() => readLegacyStepNode(metadata.loginomNode)),
  )
}

const captured = Schema.Struct({ ...SavedPackageSnapshot.fields, packagePath: Schema.NonEmptyString })

export const SchemaPair = Schema.Struct({ before: captured, after: captured })

export type SchemaPair = typeof SchemaPair.Type

const snapshot = Schema.Union([
  SavedPackageSnapshot,
  Schema.Struct({
    source: Schema.Literal("window"),
    scope: Schema.Literal("active_workflow"),
    complete: Schema.Literal(false),
    observed_at: Schema.String,
    limitations: Schema.optionalKey(Schema.Array(Schema.String)),
    package: Schema.Struct({ name: Schema.NullOr(Schema.String) }),
    workflow: Schema.Struct({
      ...graph.fields,
      ...WorkflowTarget.fields,
      navigation_path: Schema.Array(Schema.String),
    }),
  }),
])

export type Snapshot = typeof snapshot.Type

const sessionSnapshot = Schema.Struct({
  snapshot: Schema.NullOr(snapshot),
  reason: Schema.optionalKey(Schema.Literal("saveRequired")),
})

export type SessionSnapshot = typeof sessionSnapshot.Type

export const PackageSchema = Rpc.define({
  id: "loginom.package",
  methods: {
    storedSchema: {
      input: Schema.toStandardSchemaV1(StoredPackage),
      output: Schema.toStandardSchemaV1(Schema.Struct({ snapshot: Schema.NullOr(snapshot) })),
      errors: StoredPackageSchemaErrors,
    },
    schema: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({
          sessionID: Schema.NonEmptyString,
          target: Schema.optionalKey(
            Schema.Struct({ ...WorkflowTarget.fields, stored: Schema.optionalKey(Schema.Boolean) }),
          ),
          source: Schema.optionalKey(Schema.Literals(["saved", "window"])),
        }),
      ),
      errors: { invalid_session: Schema.toStandardSchemaV1(Schema.Struct({})) },
      output: Schema.toStandardSchemaV1(sessionSnapshot),
    },
  },
  events: {},
})

export function guid(value: string) {
  const normalized = value.replace(/^\{(.*)\}$/, "$1").toLowerCase()

  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(normalized) ? normalized : undefined
}

export type Finding = { text: string; nodeGuids: readonly string[]; packageGuid: string }

const decodeFinding = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      text: Schema.NonEmptyString,
      node_guids: Schema.Array(Schema.String),
      package_guid: Schema.String,
    }),
  ),
)

export function readFinding(code: string): Finding | undefined {
  const decoded = decodeFinding(code)

  if (Option.isNone(decoded)) return
  const text = decoded.value.text.trim()
  const packageGuid = guid(decoded.value.package_guid)
  const nodeGuids = decoded.value.node_guids.map(guid).filter((value) => value !== undefined)

  if (!text || !packageGuid || !nodeGuids.length) return

  return { text, nodeGuids: [...new Set(nodeGuids)], packageGuid }
}

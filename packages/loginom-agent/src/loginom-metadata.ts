import { CopyRevision } from "@loginom-ai-agent/loginom-host/package-copy"
import { ManualEdits } from "@loginom-ai-agent/loginom-host/manual-edits"
import { LoginomReceiptIdentity } from "@loginom-ai-agent/loginom-host/loginom-result"
import { Busy } from "@loginom-ai-agent/loginom-host/step-progress"
import { PackageAccess } from "@loginom-ai-agent/loginom-host/package-access"
import { Step, type StepFields } from "@loginom-ai-agent/loginom-host/step-state"
import { Option, Schema } from "effect"
import {
  LOGINOM_METADATA_FIELD_MAX_BYTES,
  LOGINOM_METADATA_MAX_BYTES,
  loginomMetadataBytes,
  withLoginomMetadata,
} from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const id = Schema.NonEmptyString
const stepNodeID = Schema.NonEmptyString.check(Schema.isMaxLength(256))
const stepNode = Schema.Struct({
  document_id: stepNodeID,
  workflow_id: stepNodeID,
  node_id: stepNodeID,
  label: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(2048))),
})

const nodeIdentity = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.:-]{1,128}$/))
const guid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
const manualEditsInput = Schema.Union([
  Schema.Struct({ edits: ManualEdits.fields.edits, omitted: Schema.optional(count) }),
  ManualEdits.fields.edits,
])

const savedPackageIdentity = { saveOperationId: id, packagePath: Schema.String }
const savedChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("node_added"), nodeId: id }),
  Schema.Struct({ kind: Schema.Literal("node_missing"), nodeId: id, before: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("node_renamed"),
    nodeId: id,
    before: Schema.String,
    saved: Schema.String,
    observedBeforeSave: Schema.String,
    repair: Schema.Struct({ label: Schema.String, prompt: Schema.String }),
  }),
  Schema.Struct({
    kind: Schema.Literals(["sorting_key_order", "sorting_field_order"]),
    nodeId: id,
    label: Schema.String,
    before: Schema.Array(Schema.String),
    saved: Schema.Array(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literals(["link_added", "link_removed"]), endpoints: Schema.Tuple([id, id, id, id]) }),
])
const graphScope = Schema.Literals(["activeWorkflow", "package"])
const savedPackageGraph = Schema.Union([
  Schema.Struct({ ...savedPackageIdentity, status: Schema.Literal("unavailable") }),
  Schema.Struct({
    ...savedPackageIdentity,
    status: Schema.Literal("compared"),
    scope: graphScope,
    savedLabels: Schema.Array(Schema.Struct({ nodeId: id, label: Schema.String })),
    changes: Schema.Array(savedChange),
    uncheckedSorting: Schema.Array(id),
    renameAttribution: Schema.Literals(["unconfirmed", "observed_during_save"]),
  }),
])

const cell = Schema.Struct({
  type: Schema.String,
  is_null: Schema.optional(Schema.Boolean),
  value: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null])),
  decimal: Schema.optional(Schema.String),
  representation: Schema.optional(Schema.String),
  display_text: Schema.optional(Schema.String),
  precision: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  cell_type: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  non_finite: Schema.optional(Schema.String),
})
const column = Schema.Struct({
  index: count,
  name: Schema.String,
  label: Schema.optional(Schema.String),
  type: Schema.String,
  data_kind: Schema.optional(Schema.String),
})
const outputDetails = Schema.Struct({
  delivered: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("preview") }),
    Schema.Struct({ kind: Schema.Literal("rows"), rows: Schema.Array(Schema.Array(Schema.Json)) }),
    Schema.Struct({
      kind: Schema.Literal("unavailable"),
      reason: Schema.Literals(["projection_limit", "rows_redacted"]),
    }),
  ]),
  sampleLimitation: Schema.optional(Schema.Literal("more_rows_not_delivered")),
  columns: Schema.optional(Schema.Array(column)),
  columnsLimitation: Schema.optional(Schema.Literal("projection_limit")),
  nullColumns: Schema.optional(Schema.Array(count)),
  input: Schema.optional(
    Schema.Struct({
      operationId: Schema.NonEmptyString,
      executionId: Schema.NonEmptyString,
      portGuid: Schema.NonEmptyString,
    }),
  ),
})

export const LoginomEvidence = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tableRead"),
    port: count,
    portGuid: id,
    rowsRead: count,
    rowCount: count,
    executionId: Schema.optional(id),
  }).check(Schema.makeFilter((read) => read.rowsRead <= read.rowCount)),
  Schema.Struct({ kind: Schema.Literal("executed"), executionId: id, scope: graphScope }),
  Schema.Struct({ kind: Schema.Literal("saved"), path: id }),
  Schema.Struct({ kind: Schema.Literal("reopenedGraphRead"), nodeCount: count, scope: graphScope }),
  Schema.Struct({ kind: Schema.Literal("savedFilePresence"), fileExists: Schema.NullOr(Schema.Boolean) }),
  Schema.Struct({
    kind: Schema.Literal("savedFileRead"),
    nodeCount: count,
    scope: Schema.Literal("package"),
    workflowGuidMatch: Schema.NullOr(Schema.Boolean),
    file: Schema.Struct({
      mtime: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)),
      size: Schema.Int.check(Schema.isGreaterThan(0)),
      hash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
    }),
  }),
])
const receiptStart = {
  runtimeId: Schema.String.check(Schema.isUUID()),
  documentId: id,
  startSequence: Schema.Int.check(Schema.isGreaterThan(0)),
}
const receiptWindow = Schema.Struct({
  ...receiptStart,
  confirmedSequence: count,
}).check(Schema.makeFilter((window) => window.startSequence < window.confirmedSequence))
const verificationRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("save"), original: Schema.Boolean, ...receiptStart }),
  Schema.Struct({ kind: Schema.Literal("node"), execute: Schema.Boolean, tableRead: Schema.Boolean }),
])

const packagePath = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/i),
  Schema.makeFilter((path) => !path.split("/").some((part) => part === "." || part === "..")),
)
const coverage = Schema.Literals(["complete", "partial", "unavailable"])
export const LoginomPackageVariables = Schema.Struct({
  source: Schema.Literal("saved"),
  definitionsCoverage: coverage,
  defaultsCoverage: coverage,
  usagesCoverage: Schema.Literal("partial"),
  truncated: Schema.optional(Schema.Boolean),
  definitions: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String }))),
  defaults: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String }))),
  usages: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.Literals(["template", "binding"]),
      scope: Schema.Literals(["package", "control", "unknown"]),
      module: Schema.String,
      branch: Schema.Array(Schema.String),
      nodeId: Schema.String,
      nodeLabel: Schema.String,
      parameter: Schema.String,
    }),
  ),
})
const agentCopy = Schema.Struct({ originalPath: packagePath, path: packagePath, revision: Schema.optionalKey(CopyRevision) })

export const PackageSchemaRef = Schema.Struct({
  source: Schema.Literal("window"),
  generation: count,
  document_id: id,
  workflow_id: id,
})

export const ExportMetadata = Schema.Struct({
  artifactId: id,
  verificationId: id,
  name: id,
  destination: id,
  bytes: count,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  freshnessBasis: Schema.optionalKey(
    Schema.Literals(["native_absence_check_and_completed_execution", "explicit_replace_and_completed_native_execution"]),
  ),
  node: Schema.Struct({ documentId: id, workflowId: id, nodeId: id }),
})

const Upload = Schema.Struct({
  operationId: id,
  runtimeId: Schema.optional(Schema.String.check(Schema.isUUID())),
  name: Schema.NonEmptyString,
  folder: Schema.NonEmptyString,
  destination: Schema.NonEmptyString,
  issue: Schema.optional(Schema.Literals(["open_unconfirmed", "response_budget"])),
}).check(Schema.makeFilter((upload) => loginomMetadataBytes(upload) <= LOGINOM_METADATA_FIELD_MAX_BYTES.upload))
const isUpload = Schema.is(Upload)
const readOutputs = Schema.Struct({ ports: Schema.Array(count), variablePorts: Schema.Array(count) })
const extensionFields = {
  kind: Schema.Literals(["add", "configure", "execute", "export", "read", "save", "upload"]),
  upload: Upload,
  busy: Busy,
  step: Step,
  export: ExportMetadata,
  manualEdits: ManualEdits,
  stepNode,
  verificationStale: Schema.Boolean,
  savedPackageGraph,
  evidence: Schema.Array(LoginomEvidence),
  receiptWindow,
  verificationRequest,
  readSelection: Schema.Struct({ ...readOutputs.fields, defaults: Schema.optional(readOutputs) }),
  packageAccess: PackageAccess,
  packageVariables: LoginomPackageVariables,
  agentCopy,
  outputConfiguration: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("confirmed"), readback: Schema.Json }),
    Schema.Struct({
      kind: Schema.Literal("unavailable"),
      reason: Schema.Literals(["configuration_not_confirmed", "projection_limit"]),
    }),
  ]),
  package_schema: PackageSchemaRef,
}
const fields = {
  ...extensionFields,
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  status: Schema.Literals(["SUCCEEDED", "FAILED", "NOT_APPLIED", "AMBIGUOUS"]),
  phase: Schema.String,
  node: Schema.Struct({ guid: Schema.NonEmptyString, label: Schema.String, type: Schema.NonEmptyString }),
  executionId: Schema.String,
  executionStatus: Schema.Literals(["not_requested", "pending", "completed", "cancelled", "unknown", "failed"]),
  effectPossible: Schema.Boolean,
  cleanupComplete: Schema.Boolean,
  limitations: Schema.Array(Schema.String),
  nextStep: Schema.Struct({ tool: Schema.optional(Schema.String), instruction: Schema.String }),
  ports: Schema.Array(
    Schema.Struct({
      index: count,
      guid: Schema.NonEmptyString,
      rowCount: count,
      columnCount: count,
      preview: Schema.optional(
        Schema.Struct({
          schema: Schema.Array(column),
          sample: Schema.Array(Schema.Array(cell)).check(Schema.isMaxLength(10)),
          sampleComplete: Schema.Boolean,
        }),
      ),
      details: Schema.optional(outputDetails),
    }),
  ),
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    source: Schema.Literals(["loginom", "runtime", "host"]),
    attribution: Schema.optional(Schema.Literals(["verified_node", "after_launch"])),
    node: Schema.optional(
      Schema.Struct({
        document_id: nodeIdentity,
        workflow_id: nodeIdentity,
        node_id: Schema.String.check(Schema.isPattern(new RegExp(`^(?:\\{${guid}\\}|${guid})$`, "i"))),
      }),
    ),
  }).check(
    Schema.makeFilter((error) => !error.node || (error.source === "loginom" && error.attribution === "verified_node")),
  ),
  files: Schema.Array(Schema.Struct({ artifactId: Schema.NonEmptyString, name: Schema.String, bytes: count })),
}
const omittedPath = Schema.String.check(Schema.isMaxLength(64))
const diagnostics = {
  dropped: Schema.Array(id),
  omitted: Schema.Record(omittedPath, count),
}
const rawFields = { ...fields, ...diagnostics }
const optional = Object.fromEntries(
  Object.entries(rawFields).map(([key, schema]) => [key, Schema.optional(schema)]),
) as {
  [K in keyof typeof rawFields]: Schema.optional<(typeof rawFields)[K]>
}

export const LoginomMetadata = Schema.Struct({ ...LoginomReceiptIdentity.fields, ...optional }).check(
  Schema.makeFilter((metadata) => loginomMetadataBytes(metadata) <= LOGINOM_METADATA_MAX_BYTES, {
    expected: "Loginom metadata of at most 16 KiB in UTF-8 JSON",
  }),
  Schema.makeFilter(
    (metadata) =>
      Object.entries(LOGINOM_METADATA_FIELD_MAX_BYTES).every(([key, limit]) => {
        const value = metadata[key as keyof typeof LOGINOM_METADATA_FIELD_MAX_BYTES]
        return value === undefined || loginomMetadataBytes(value) <= limit
      }),
    { expected: "Loginom metadata fields within their UTF-8 JSON byte budgets" },
  ),
)
export type LoginomMetadata = typeof LoginomMetadata.Type

type Extension = keyof typeof extensionFields
export type LoginomMetadataFields = Partial<Pick<LoginomMetadata, Extension | "omitted">>
export type LoginomMetadataInput = {
  toolCallId: string
  operation?: Pick<LoginomMetadata, "operationId" | "state">
  host?: unknown
  agent?: LoginomMetadataFields
  duplicateArtifactId?: string
}

const decodeIdentity = Schema.decodeUnknownOption(LoginomReceiptIdentity)
const decodeBlock = Schema.decodeUnknownOption(LoginomMetadata)
const fieldDecoders = Object.entries(rawFields).map(([key, schema]) => ({
  key,
  decode: Schema.decodeUnknownOption(
    key === "manualEdits" ? manualEditsInput : schema,
    key === "packageVariables" ? { onExcessProperty: "error" } : undefined,
  ),
  limit: LOGINOM_METADATA_FIELD_MAX_BYTES[key as keyof typeof LOGINOM_METADATA_FIELD_MAX_BYTES],
}))

const decodeEvidence = Schema.decodeUnknownOption(LoginomEvidence)
const decodeOmittedEntry = Schema.decodeUnknownOption(Schema.Tuple([omittedPath, count]))
const decodeError = Schema.decodeUnknownOption(fields.error)

function readFields(value: Record<string, unknown>, extensionOnly = false) {
  const accepted: Record<string, unknown> = {}
  const dropped = Object.keys(value).filter(
    (key) =>
      !Object.hasOwn(LoginomReceiptIdentity.fields, key) &&
      !Object.hasOwn(extensionOnly ? extensionFields : fields, key) &&
      key !== "omitted" &&
      key !== "dropped",
  )
  const omittedEntries =
    typeof value.omitted === "object" && value.omitted !== null && !Array.isArray(value.omitted)
      ? Object.entries(value.omitted).flatMap((entry) => {
          const decoded = decodeOmittedEntry(entry)
          return Option.isSome(decoded) ? [decoded.value] : []
        })
      : []
  let omitted = omittedEntries.length ? Object.fromEntries(omittedEntries) : undefined
  for (const { key, decode, limit } of fieldDecoders) {
    if (key === "omitted" || (extensionOnly && !Object.hasOwn(extensionFields, key))) continue
    if (!Object.hasOwn(value, key)) continue
    const field = value[key]
    if (field === undefined) continue
    if (key === "evidence" && Array.isArray(field)) {
      const evidence = field.flatMap((fact: unknown) => {
        const decoded = decodeEvidence(fact)
        return Option.isSome(decoded) ? [decoded.value] : []
      })
      accepted.evidence = evidence
      if (evidence.length < field.length) {
        omitted = { ...omitted, evidence: (omitted?.evidence ?? 0) + field.length - evidence.length }
      }
      continue
    }
    const decoded = decode(field)
    if (
      Option.isSome(decoded) &&
      (limit !== undefined ||
        Array.isArray(decoded.value) ||
        loginomMetadataBytes(decoded.value) <= LOGINOM_METADATA_MAX_BYTES)
    ) {
      accepted[key] = decoded.value
    } else if (Object.hasOwn(fields, key)) {
      dropped.push(key)
    }
  }
  return { accepted, dropped, omitted }
}

export function decodeLoginomMetadata(
  value: unknown,
  input?: LoginomMetadataInput,
  writeStep?: typeof StepFields.Type,
): LoginomMetadata | undefined {
  const base = Option.getOrUndefined(decodeIdentity(value))
  const manualOperationId = input?.operation?.operationId ?? base?.operationId
  const hostFields: Record<string, unknown> =
    typeof input?.host === "object" && input.host !== null ? { ...input.host } : {}
  const { error: runtimeError, ...host } = hostFields
  let result: { _meta?: Record<string, unknown> } = {}
  // The pending step's identity owns the feed even when the current call has its own receipt.
  if (base && (!writeStep || writeStep.operationId === base.operationId) && typeof value === "object" && value !== null) {
    const { accepted, dropped, omitted } = readFields(value as Record<string, unknown>)
    if (input?.duplicateArtifactId && Array.isArray(accepted.files)) {
      const files = accepted.files.filter((file) => file.artifactId !== input.duplicateArtifactId)
      if (files.length) accepted.files = files
      else delete accepted.files
    }
    const terminalFailure =
      base.state === "settled" &&
      (accepted.status === "FAILED" || accepted.status === "AMBIGUOUS" || accepted.status === "NOT_APPLIED")
    const error = terminalFailure ? Option.getOrUndefined(decodeError(runtimeError)) : undefined
    const nativeError =
      error?.source === "loginom" && error.code === "NODE_EXECUTION_FAILED" && error.attribution ? error : undefined
    if (runtimeError !== undefined && !nativeError) dropped.push("error")
    result = withLoginomMetadata(result, {
      receipt: { ...base, ...accepted, ...(omitted && { omitted }) },
      error: nativeError,
      dropped,
    })
  }
  if (writeStep) {
    result = withLoginomMetadata(result, { ...writeStep })
  }
  for (const source of [host, input?.agent]) {
    if (typeof source !== "object" || source === null) continue
    const { accepted, dropped, omitted } = readFields({ ...source }, true)
    // A blocked write keeps its original step identity. The current call can
    // show its manual-edit notice in text without attributing it to that step.
    if ("manualEdits" in source && (!manualOperationId || (writeStep && manualOperationId !== writeStep.operationId))) {
      delete accepted.manualEdits
      delete accepted.verificationStale
    }
    const upload = isUpload(accepted.upload) ? accepted.upload : undefined
    const uploadReceipt = upload && ({ operationId: upload.operationId, state: "settled", status: "SUCCEEDED" } as const)
    // An upload can accompany another receipt. Its identity lives in upload.operationId.
    if (accepted.kind === "upload") delete accepted.kind
    const primaryUpload = !input?.operation && !result._meta?.loginom && accepted.kind === undefined
      ? uploadReceipt
      : undefined
    result = withLoginomMetadata(result, {
      ...accepted,
      ...(primaryUpload ? { kind: "upload" } : {}),
      ...(result._meta?.loginom
        ? {}
        : primaryUpload
          ? { receipt: primaryUpload }
          : (input?.operation ?? { operationId: input?.toolCallId, state: "settled" })),
      dropped,
      omitted,
    })
  }
  return Option.getOrUndefined(decodeBlock(result._meta?.loginom))
}

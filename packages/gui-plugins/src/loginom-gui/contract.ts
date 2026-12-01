import { WindowIdentity } from "@loginom-ai-agent/loginom-host/window-identity"
import { Contract, Ipc } from "@opencode/plugin/gui"
import { Location } from "@opencode/schema/location"
import { Rpc } from "@opencode/schema/rpc"
import { Option, Schema } from "effect"
import type { Package } from "./package-model"

const port = Schema.Struct({
  guid: Schema.NullOr(Schema.String),
  name: Schema.String,
  direction: Schema.Literals(["input", "output"]),
  index: Schema.Number,
  kind: Schema.String,
})

const node = Schema.Struct({
  guid: Schema.NullOr(Schema.String),
  label: Schema.String,
  type: Schema.String,
  position: Schema.NullOr(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
  ports: Schema.Array(port),
  boundary_role: Schema.optionalKey(Schema.Literals(["input", "output"])),
  filter_conditions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        field: Schema.String,
        relation: Schema.String,
        join: Schema.NullOr(Schema.String),
        value: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  grouping_fields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        field: Schema.String,
        role: Schema.Literals(["group", "measure"]),
        functions: Schema.NullOr(Schema.String),
      }),
    ),
  ),
})

const endpoint = Schema.Struct({
  node_guid: Schema.NullOr(Schema.String),
  port_guid: Schema.NullOr(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  index: Schema.optionalKey(Schema.Number),
})

const graph = Schema.Struct({
  nodes: Schema.Array(node),
  links: Schema.Array(Schema.Struct({ source: endpoint, target: endpoint })),
})

export type Graph = typeof graph.Type

export type Node = typeof node.Type

export type Port = typeof port.Type

export type Endpoint = typeof endpoint.Type

export type Workflow = Graph & {
  readonly key: readonly string[]
  readonly label: string
  readonly submodels: readonly Workflow[]
}

const saved: Schema.Codec<Workflow> = Schema.Struct({
  ...graph.fields,
  key: Schema.Array(Schema.String),
  label: Schema.String,
  submodels: Schema.Array(Schema.suspend((): Schema.Codec<Workflow> => saved)),
})

const WorkflowTarget = Schema.Struct({ document_id: Schema.NonEmptyString, workflow_id: Schema.NonEmptyString })

const snapshot = Schema.Union([
  Schema.Struct({
    source: Schema.Literal("saved"),
    scope: Schema.Literal("package"),
    complete: Schema.Literal(true),
    observed_at: Schema.String,
    package: Schema.Struct({ name: Schema.String, guid: Schema.NullOr(Schema.String) }),
    workflows: Schema.Array(saved),
    target: Schema.optionalKey(WorkflowTarget),
  }),
  Schema.Struct({
    source: Schema.Literal("window"),
    scope: Schema.Literal("active_workflow"),
    complete: Schema.Literal(false),
    observed_at: Schema.String,
    limitations: Schema.optionalKey(Schema.Array(Schema.String)),
    package: Schema.Struct({ name: Schema.NullOr(Schema.String) }),
    workflow: Schema.Struct({
      ...graph.fields,
      document_id: Schema.NonEmptyString,
      workflow_id: Schema.NonEmptyString,
      navigation_path: Schema.Array(Schema.String),
    }),
  }),
])

export type Snapshot = typeof snapshot.Type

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

export const PackageSchema = Rpc.define({
  id: "loginom.package",
  methods: {
    schema: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({
          sessionID: Schema.NonEmptyString,
          target: Schema.optionalKey(WorkflowTarget),
          source: Schema.optionalKey(Schema.Literals(["saved", "window"])),
        }),
      ),
      errors: { invalid_session: Schema.toStandardSchemaV1(Schema.Struct({})) },
      output: Schema.toStandardSchemaV1(
        Schema.Struct({ snapshot: Schema.NullOr(snapshot), reason: Schema.optionalKey(Schema.Literal("saveRequired")) }),
      ),
    },
  },
  events: {},
})

function guid(value: string) {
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

export type PackageConnectionIdentity = { readonly server: string; readonly key: string; readonly generation: number }

/** A package for an action: from Loginom, a file picked on this computer, or an `.lgp` attached to the composer by its server path. */
export type PackageInput =
  | { kind: "loginom"; package: Package }
  | { kind: "file"; file: File }
  | { kind: "path"; name: string; path: string }

export type RemotePackageSelection = Extract<PackageInput, { kind: "loginom" }> & {
  connection: PackageConnectionIdentity
}

export type PackageSelection = Extract<PackageInput, { kind: "file" }> | RemotePackageSelection

export type PackageAction = {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly acceptsFile?: boolean
  run(input: PackageInput): void
}

export const PackagePicker = Contract.define<
  {
    open(action: PackageAction): void
    pick(select: (input: PackageInput) => void, showPage: () => void): void
    register(action: PackageAction): () => void
  },
  "loginom-gui.package-picker"
>("loginom-gui.package-picker")

const Session = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))

export const WindowTarget = Schema.Struct({
  sessionID: Session,
  location: Location.Ref,
  identity: Schema.optionalKey(WindowIdentity),
})

export const Focus = Schema.Literals(["focused", "no-window", "starting", "taskbar", "manual", "workspace-unavailable"])

export const WindowFeedback = Schema.Struct({
  focus: Focus,
  layout: Schema.optional(Schema.Literals(["layout-unavailable", "split-incomplete"])),
})

export const LoginomWindow = Ipc.define({
  id: "loginom-gui.window",
  methods: {
    track: { input: Schema.Union([Session, Schema.Literal(false), Schema.Null]) },
    show: {
      input: Schema.Struct({ ...WindowTarget.fields, fromSessionID: Schema.optionalKey(Session) }),
      output: WindowFeedback,
    },
  },
})

const ProxyStatus = Schema.Literals(["none", "timeout", "failed", "unreachable", "socks-only"])

const ProxySetting = Schema.Struct({ enabled: Schema.Boolean, status: ProxyStatus })

export type SystemProxySetting = typeof ProxySetting.Type

export const SystemProxy = Ipc.define({
  id: "loginom-gui.system-proxy",
  state: ProxySetting,
  methods: {
    get: { output: ProxySetting },
    set: { input: Schema.Boolean },
  },
})

export const DashboardTarget = Schema.Struct({
  id: Schema.String,
  directory: Schema.String,
  nodeName: Schema.String,
  action: Schema.Literals(["create", "edit"]),
  notice: Schema.optional(Schema.Struct({ kind: Schema.String })),
})

export const DashboardLink = Schema.Union([Schema.Struct({ id: Schema.String, code: Schema.String }), DashboardTarget])

export const DashboardPreview = Ipc.define({
  id: "loginom-gui.dashboard",
  methods: {
    open: {
      input: Schema.Struct({ url: Schema.String }),
      output: Schema.Struct({ id: Schema.String }),
    },
    close: {
      input: Schema.Struct({ id: Schema.String }),
      output: Schema.Void,
    },
  },
})

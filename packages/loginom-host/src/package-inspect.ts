import { Option, Schema } from "effect"
import { PackagePath } from "./package-access"

// The Host may first wait a minute for a connection that is still starting (host-port.ts).
export const packageInspectTimeout = 210_000
export const PackageInspectRequest = Schema.Struct({ path: PackagePath })

const Port = Schema.Struct({ guid: Schema.String, name: Schema.String, displayName: Schema.String })
const Link = Schema.Struct({
  sourceNodeGuid: Schema.String,
  sourcePortGuid: Schema.String,
  targetNodeGuid: Schema.String,
  targetPortGuid: Schema.String,
})
const Scalar = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null])
const Settings = Schema.Record(Schema.String, Schema.Union([
  Scalar,
  Schema.Array(Schema.Union([Scalar, Schema.Record(Schema.String, Scalar)])),
]))
const ServiceNode = Schema.Struct({
  guid: Schema.String,
  name: Schema.String,
  label: Schema.String,
  description: Schema.String,
  engineKind: Schema.String,
  inputPorts: Schema.Array(Port),
  outputPorts: Schema.Array(Port),
  settings: Settings,
})
const Node = Schema.Struct({
  ...ServiceNode.fields,
  engineInterfaces: Schema.Array(Schema.String),
  isExport: Schema.Boolean,
  serviceInputPorts: Schema.Array(Port),
  serviceOutputPorts: Schema.Array(Port),
})
type Workflow = {
  readonly nodes: readonly (typeof Node.Type & { readonly submodel?: Workflow })[]
  readonly serviceNodes: readonly typeof ServiceNode.Type[]
  readonly links: readonly typeof Link.Type[]
  readonly serviceLinks: readonly typeof Link.Type[]
}
const Workflow: Schema.Codec<Workflow> = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({
    ...Node.fields,
    submodel: Schema.optionalKey(Schema.suspend((): Schema.Codec<Workflow> => Workflow)),
  })),
  serviceNodes: Schema.Array(ServiceNode),
  links: Schema.Array(Link),
  serviceLinks: Schema.Array(Link),
})
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const PackageInspection = Schema.Struct({
  version: Schema.NullOr(Schema.String),
  path: PackagePath,
  name: Schema.String,
  isModified: Schema.Boolean,
  truncated: Schema.Boolean,
  exportsPresent: Schema.Array(Schema.Struct({
    label: Schema.String,
    guid: Schema.String,
    module: Schema.String,
    engineKind: Schema.String,
  })),
  modules: Schema.Array(Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    label: Schema.String,
    workflow: Workflow,
  })),
  stats: Schema.Struct({
    moduleCount: Count,
    nodeCount: Count,
    submodelCount: Count,
    linkCount: Count,
    disconnectedNodeGuids: Schema.Array(Schema.String),
    genericNamedNodeGuids: Schema.Array(Schema.String),
  }),
})
export type PackageInspection = typeof PackageInspection.Type

const decodeInspection = Schema.decodeUnknownOption(PackageInspection, { onExcessProperty: "error" })

export function decodePackageInspection(value: unknown): PackageInspection {
  const result = decodeInspection(value)
  if (Option.isNone(result)) throw Error("LOGINOM_REPLY_INVALID")
  return result.value
}

import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

const standard = Schema.toStandardSchemaV1
const session = Schema.Struct({ sessionID: Schema.NonEmptyString })
const empty = standard(Schema.Struct({}))
const positive = Schema.Int.check(Schema.isGreaterThan(0))

export const PackageSnapshot = Schema.Struct({
  open: Schema.NullOr(Schema.Boolean),
  path: Schema.NullOr(Schema.String),
  modified: Schema.NullOr(Schema.Boolean),
  modifiedDetectedAt: Schema.NullOr(Schema.Int),
  lastSave: Schema.NullOr(Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int })),
  staleForSeconds: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
})

export const PackageState = Rpc.define({
  id: "loginom.package-state",
  methods: { snapshot: { input: standard(session), output: standard(PackageSnapshot) } },
  events: {},
})

export const WindowList = Schema.Array(
  Schema.Struct({
    sessionID: Schema.NonEmptyString,
    generation: positive,
    openedAt: positive,
    state: Schema.Literals(["open", "minimized", "busy"]),
    package: Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String), path: Schema.NullOr(Schema.String) })),
  }),
)
export type ListedWindow = (typeof WindowList.Type)[number]

export const Windows = Rpc.define({
  id: "loginom.windows",
  methods: { list: { input: empty, output: standard(WindowList) } },
  events: { changed: { schema: empty } },
})

export const BusySnapshot = Schema.Struct({
  busy: Schema.NullOr(
    Schema.Struct({
      version: Schema.Literal(1),
      windowId: Schema.String,
      operationId: Schema.String,
      active: Schema.Boolean,
    }),
  ),
})

export const Work = Rpc.define({
  id: "loginom.work",
  methods: { busy: { input: standard(session), output: standard(BusySnapshot) } },
  events: {},
})

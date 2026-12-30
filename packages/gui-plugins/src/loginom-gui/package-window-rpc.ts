import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

const standard = Schema.toStandardSchemaV1

const empty = standard(Schema.Struct({}))

const locale = Schema.optionalKey(Schema.Literals(["ru", "en"]))

const positive = Schema.Int.check(Schema.isGreaterThan(0))

export const WindowList = Schema.Array(
  Schema.Struct({
    sessionID: Schema.NonEmptyString,
    generation: positive,
    openedAt: positive,
    // The network closed while this window was open: it has to go, and its package has unsaved changes.
    leaving: Schema.optionalKey(Schema.Literal(true)),
    state: Schema.Literals(["open", "minimized", "busy"]),
    package: Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String), path: Schema.NullOr(Schema.String) })),
  }),
)

export type ListedWindow = (typeof WindowList.Type)[number]

export const Windows = Rpc.define({
  id: "loginom.windows",
  methods: { list: { input: standard(Schema.Struct({ locale })), output: standard(WindowList) } },
  events: {
    changed: { schema: empty },
    openChat: { schema: standard(Schema.Struct({ sessionID: Schema.NonEmptyString })) },
  },
})

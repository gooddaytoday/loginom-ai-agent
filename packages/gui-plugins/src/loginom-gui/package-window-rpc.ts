import { Busy } from "@loginom-ai-agent/loginom-host/step-progress"
import { Rpc } from "@opencode/schema/rpc"
import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"

const standard = Schema.toStandardSchemaV1
const empty = standard(Schema.Struct({}))
const positive = Schema.Int.check(Schema.isGreaterThan(0))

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

export const BusySnapshot = Schema.Struct({ busy: Schema.NullOr(Busy) })

export const Work = Rpc.define({
  id: "loginom.work",
  methods: { busy: { input: standard(Schema.Struct({ sessionID: SessionID })), output: standard(BusySnapshot) } },
  events: {},
})

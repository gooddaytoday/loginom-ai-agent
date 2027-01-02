import { WindowList } from "@loginom-ai-agent/loginom-host/windows"
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

const empty = { type: "object", additionalProperties: false } as const

// A snapshot of headed conversation runtimes in the requested Location. Use sessionID with
// the existing window actions and read a fresh snapshot on every invalidation.
export const windowsRpc = Rpc.define({
  id: "loginom.windows",
  methods: {
    list: {
      // The language the person reads the chat in: the panel in the Loginom window speaks it too.
      input: Schema.toStandardSchemaV1(Schema.Struct({ locale: Schema.optionalKey(Schema.Literals(["ru", "en"])) })),
      output: Schema.toStandardSchemaV1(WindowList),
    },
  },
  events: {
    // Invalidate the snapshot in every Location without broadcasting paths.
    changed: { schema: empty },
    // «Открыть чат» in the panel of the Loginom window: one application window shows the conversation and comes forward.
    openChat: { schema: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Schema.NonEmptyString })) },
    // A link of Loginom in the web service, whose page opens it in the person's own browser.
    openLink: { schema: Schema.toStandardSchemaV1(Schema.Struct({ url: Schema.NonEmptyString })) },
    // A file for the person's computer, in the folder of this Location. The same page saves it.
    saveFile: { schema: Schema.toStandardSchemaV1(Schema.Struct({ path: Schema.NonEmptyString })) },
  },
})

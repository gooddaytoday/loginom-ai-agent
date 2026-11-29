import { Plugin, Store } from "@opencode/plugin/gui"
import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import en from "./i18n/en"
import graph from "./i18n/graph-en"
import schema from "./i18n/schema-en"
import { dict as steps } from "./i18n/step-en"

export default Plugin.define({
  i18n: builtinCatalog({ en: { ...en, ...steps, ...graph, ...schema }, ru: () => import("./i18n/ru") }),
  stores: {
    startExamples: Store.global(Schema.Struct({ dismissed: Schema.Boolean, ownSessions: Schema.Int }), {
      dismissed: false,
      ownSessions: 0,
    }),
  },
})

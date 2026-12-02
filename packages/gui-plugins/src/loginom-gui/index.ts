import { OwnAction } from "@loginom-ai-agent/loginom-agent/own-actions"
import { Plugin, Store } from "@opencode/plugin/gui"
import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import en from "./i18n/en"
import { History } from "./package-model"

export default Plugin.define({
  i18n: builtinCatalog({ en, ru: () => import("./i18n/ru") }),
  stores: {
    // The old key is scoped to the Desktop installation or browser origin, without a remote server identity.
    ownActions: Store.global(Schema.Struct({ actions: Schema.Array(OwnAction) }), { actions: [] }),
    recent: Store.global(History, { accounts: {} }, "packages-recent"),
    startExamples: Store.global(Schema.Struct({ dismissed: Schema.Boolean, ownSessions: Schema.Int }), {
      dismissed: false,
      ownSessions: 0,
    }),
  },
})

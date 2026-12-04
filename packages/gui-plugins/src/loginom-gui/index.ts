import { Plugin, Store } from "@opencode/plugin/gui"
import { BuiltinStore, builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import en from "./i18n/en"
import { History } from "./package-model"
import { SidebarPins } from "./sidebar-pins"

export default Plugin.define({
  i18n: builtinCatalog({ en, ru: () => import("./i18n/ru") }),
  stores: {
    catalogFavorites: Store.global(Schema.Struct({ ids: Schema.Array(Schema.String) }), { ids: [] }),
    scenarioCopies: Store.global(Schema.Struct({ pending: Schema.Record(Schema.String, Schema.String) }), { pending: {} }),
    recent: Store.global(History, { accounts: {} }, "packages-recent"),
    startExamples: Store.global(Schema.Struct({ dismissed: Schema.Boolean, ownSessions: Schema.Int }), {
      dismissed: false,
      ownSessions: 0,
    }),
    "loginom.sidebar.pins": BuiltinStore.global(SidebarPins, { ids: [] }, "loginom.sidebar.pins"),
  },
})

import { AcceptedWriteCall } from "@loginom-ai-agent/loginom-host/step-state"
import { Plugin, Store } from "@opencode/plugin/gui"
import { BuiltinStore, builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import en from "./i18n/en"
import { History } from "./package-model"
import { SidebarPins } from "./sidebar-pins"

export default Plugin.define({
  i18n: builtinCatalog({ en, ru: () => import("./i18n/ru") }),
  stores: {
    recent: Store.global(History, { accounts: {} }, "packages-recent"),
    acceptedFileConflicts: Store.global(Schema.Record(Schema.String, Schema.Array(AcceptedWriteCall)), {}),
    startExamples: Store.global(Schema.Struct({ dismissed: Schema.Boolean, ownSessions: Schema.Int }), {
      dismissed: false,
      ownSessions: 0,
    }),
    "loginom.sidebar.pins": BuiltinStore.global(SidebarPins, { ids: [] }, "loginom.sidebar.pins"),
  },
})

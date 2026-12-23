import { Plugin, Store } from "@opencode/plugin/gui"
import { BuiltinStore, builtinCatalog } from "@opencode/plugin/gui/builtin"
import en from "./i18n/en"
import { NumberHint } from "./number-facts"
import { History, Listings } from "./package-model"
import { SidebarPins } from "./sidebar-pins"

export default Plugin.define({
  i18n: builtinCatalog({ en, ru: () => import("./i18n/ru") }),
  stores: {
    recent: Store.global(History, { accounts: {} }, "packages-recent"),
    listings: Store.global(Listings, { account: "", folders: {} }),
    "loginom.sidebar.pins": BuiltinStore.global(SidebarPins, { ids: [] }, "loginom.sidebar.pins"),
    "loginom.number.hint": BuiltinStore.global(NumberHint, { seen: false }, "loginom.number.hint"),
  },
})

import { Plugin, Store } from "@opencode/plugin/gui"
import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import en from "./i18n/en"
import turnEn from "./i18n/turn-en"

export default Plugin.define({
  i18n: builtinCatalog({
    en: { ...en, ...turnEn },
    ru: async () => {
      const [ru, turnRu] = await Promise.all([import("./i18n/ru"), import("./i18n/turn-ru")])

      return { default: { ...ru.default, ...turnRu.default } }
    },
  }),
  stores: {
    startExamples: Store.global(Schema.Struct({ dismissed: Schema.Boolean, ownSessions: Schema.Int }), {
      dismissed: false,
      ownSessions: 0,
    }),
  },
})

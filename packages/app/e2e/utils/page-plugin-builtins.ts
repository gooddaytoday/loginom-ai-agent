import { BuiltinSlot, ShellNavigation } from "@opencode/plugin/gui/builtin"
import { builtins } from "../../../gui-plugins/src/renderer"
import loginomSetup from "../../../gui-plugins/src/loginom-gui/renderer"
import { pagePlugin } from "../../component-tests/page-plugin.fixture"
import { loginomNodeFixture } from "./loginom-node-fixture"

const loginomNavigation = !!localStorage.getItem("opencode.e2e.loginom-navigation")
const loginomComposer = !!localStorage.getItem("opencode.e2e.loginom-composer")

const enabled = builtins.flatMap((item) => {
  if (item.id !== "loginom-gui") return [item]

  if (localStorage.getItem("opencode.e2e.disable-loginom-gui")) return []

  if (loginomNavigation && loginomComposer) return [item]

  return [
    {
      ...item,
      windowEntry: async () => ({
        default: (ctx: Parameters<typeof loginomSetup>[0]) => loginomSetup(filterLoginomContributions(ctx)),
      }),
    },
  ]
})

const fixture = localStorage.getItem("opencode.e2e.page-plugin")

const fixtureBuiltins = [
  ...enabled,
  ...(fixture ? [pagePlugin({ packageAction: fixture === "packages" })] : []),
  ...(localStorage.getItem("opencode.e2e.loginom-node") ? [loginomNodeFixture] : []),
]

export { fixtureBuiltins as builtins }

function filterLoginomContributions(ctx: Parameters<typeof loginomSetup>[0]) {
  return new Proxy(ctx, {
    get(target, key, receiver) {
      // SAFETY: every read other than `add` forwards unchanged, with the receiver the context's getters expect.
      // oxlint-disable-next-line no-restricted-globals, anti-slop/no-reflect-get -- Proxy forwarding requires receiver-aware property access.
      if (key !== "add") return Reflect.get(target, key, receiver)

      return (...args: Parameters<typeof ctx.add>) => {
        const [registry, contribution] = args
        if (!loginomNavigation && registry === ShellNavigation) return () => undefined

        if (
          !loginomComposer &&
          registry.id === BuiltinSlot.id &&
          typeof contribution === "object" &&
          contribution !== null &&
          "at" in contribution &&
          typeof contribution.at === "string" &&
          (contribution.at.startsWith("composer.") || contribution.at === "window.header.end")
        ) {
          return () => undefined
        }

        return target.add(...args)
      }
    },
  })
}

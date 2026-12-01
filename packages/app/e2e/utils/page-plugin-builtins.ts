import { ShellNavigation } from "@opencode/plugin/gui/builtin"
import { builtins } from "../../../gui-plugins/src/renderer"
import loginomSetup from "../../../gui-plugins/src/loginom-gui/renderer"
import { pagePlugin } from "../../component-tests/page-plugin.fixture"
import { loginomNodeFixture } from "./loginom-node-fixture"

// OpenCode's desktop scenarios keep its own sidebar and tab layout. Loginom scenarios opt into the built-in plugin's
// `ShellNavigation` with `opencode.e2e.loginom-navigation`; the rest of the plugin stays active either way.
const loginomNavigation = !!localStorage.getItem("opencode.e2e.loginom-navigation")

const enabled = builtins.flatMap((item) => {
  if (item.id !== "loginom-gui") return [item]

  if (localStorage.getItem("opencode.e2e.disable-loginom-gui")) return []

  if (loginomNavigation) return [item]

  return [
    {
      ...item,
      windowEntry: async () => ({
        default: (ctx: Parameters<typeof loginomSetup>[0]) => loginomSetup(withoutNavigation(ctx)),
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

/** The plugin's setup context, with `ShellNavigation` contributions dropped. */
function withoutNavigation<T extends Parameters<typeof loginomSetup>[0]>(ctx: T): T {
  return new Proxy(ctx, {
    get(target, key, receiver) {
      // SAFETY: every read other than `add` forwards unchanged, with the receiver the context's getters expect.
      // oxlint-disable-next-line no-restricted-globals, anti-slop/no-reflect-get -- Proxy forwarding requires receiver-aware property access.
      if (key !== "add") return Reflect.get(target, key, receiver)

      return (...args: Parameters<T["add"]>) => (args[0] === ShellNavigation ? () => undefined : target.add(...args))
    },
  })
}

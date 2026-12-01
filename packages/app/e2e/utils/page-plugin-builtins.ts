import { builtins } from "../../../gui-plugins/src/renderer"
import { pagePlugin } from "../../component-tests/page-plugin.fixture"

import { loginomNodeFixture } from "./loginom-node-fixture"

const enabled = localStorage.getItem("opencode.e2e.disable-loginom-gui")
  ? builtins.filter((item) => item.id !== "loginom-gui")
  : builtins

const fixture = localStorage.getItem("opencode.e2e.page-plugin")

const fixtureBuiltins = [
  ...enabled,
  ...(fixture ? [pagePlugin({ packageAction: fixture === "packages" })] : []),
  ...(localStorage.getItem("opencode.e2e.loginom-node") ? [loginomNodeFixture] : []),
]

export { fixtureBuiltins as builtins }

import { builtins } from "../../../gui-plugins/src/renderer"
import { pagePlugin } from "../../component-tests/page-plugin.fixture"

import { loginomNodeFixture } from "./loginom-node-fixture"

const fixture = localStorage.getItem("opencode.e2e.page-plugin")

const fixtureBuiltins = [
  ...builtins,
  ...(fixture ? [pagePlugin({ packageAction: fixture === "packages" })] : []),
  ...(localStorage.getItem("opencode.e2e.loginom-node") ? [loginomNodeFixture] : []),
]

export { fixtureBuiltins as builtins }

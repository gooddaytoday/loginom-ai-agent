import { spawnSync } from "node:child_process"
import { constants } from "node:fs"
import { access, cp, mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import release from "../../../product/loginom-release.json" with { type: "json" }

const instructions = "See docs/testing/loginom-ai-agent/README.md (Gate C)."
if (process.getuid?.() === 0) throw new Error(`Gate C preflight: run as a regular user. ${instructions}`)

const runtime = new URL("../../../loginom-runtime/client/", import.meta.url)
const dependencies = spawnSync("npm", ["ls", "--all", "--omit=dev"], { cwd: runtime, stdio: "ignore" })
if (dependencies.status !== 0) {
  throw new Error(
    `Gate C preflight: Loginom Runtime npm dependencies are missing or invalid. Run npm ci in packages/loginom-runtime/client. ${instructions}`,
  )
}
const require = createRequire(new URL("package.json", runtime))
const { chromium } = require("playwright-core")

const browser =
  process.env.LOGINOM_DOCK_TEST_BROWSER ||
  (process.env.PLAYWRIGHT_BROWSERS_PATH &&
    join(process.env.PLAYWRIGHT_BROWSERS_PATH, `chromium-${release.chromiumRevision}`, "chrome-linux64", "chrome"))
if (!browser) throw new Error(`Gate C preflight: set LOGINOM_DOCK_TEST_BROWSER to the pinned Chromium. ${instructions}`)
await access(browser, constants.X_OK).catch((cause) => {
  throw new Error(`Gate C preflight: the pinned Chromium is missing or not executable. ${instructions}`, { cause })
})

const root = await mkdtemp(join(tmpdir(), "loginom-gate-preflight-"))
try {
  // Host starts Chromium from a temporary copy, where the host's sandbox policy can differ.
  const copy = join(root, "browser")
  await cp(dirname(resolve(browser)), copy, { mode: constants.COPYFILE_FICLONE, recursive: true })
  const instance = await chromium.launch({
    executablePath: join(copy, basename(browser)),
    headless: true,
    chromiumSandbox: true,
    timeout: 15_000,
  })
  await instance.close()
} catch (cause) {
  throw new Error(`Gate C preflight: pinned Chromium failed to start with its sandbox enabled. ${instructions}`, {
    cause,
  })
} finally {
  await rm(root, { force: true, recursive: true })
}

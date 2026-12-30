import { expect, test, type Page } from "@playwright/test"
import pkg from "../../../../package.json" with { type: "json" }
import { SERVER, type SeedInput } from "../utils/app"
import { openHeldStart } from "../utils/direction"
import { isNarrow, tabsTrigger } from "../utils/narrow-layout"
import { expectAppVisible } from "../utils/waits"
import { mockWorkspace } from "../utils/workspace"

const current = process.env.VITE_OPENCODE_VERSION ?? pkg.version
const SEEN = "opencode.global.dat:plugin.updater.seen"
const upgraded = { storage: { "highlights.v1": { version: "1.9.1" } } }

test("a rejected update check shows one failure title without repeating it as a description", async ({ page }) => {
  await mockWorkspace(page, { name: "UpdateCheck", sessions: [] })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "stopped", updater: "" })}`,
  )
  const settings = page.getByTestId("settings-screen")
  const check = settings.getByRole("button", { name: "Check now", exact: true })
  await expect(check).toBeEnabled()
  await check.click()
  await expect(page.getByText("Request failed", { exact: true })).toBeVisible()
  await expect(page.getByText("Request failed", { exact: true })).toHaveCount(1)
  await expect(page.getByText("You're up to date", { exact: true })).toHaveCount(0)
})

test("restores Settings after an upgrade when no product changelog is configured", async ({ page }) => {
  const requests = await blockUpstreamChangelog(page)
  await mockWorkspace(page, { name: "Whats New", sessions: [], seed: upgraded })
  const app = await openHeldStart(page, "/settings")
  await app.start()
  await expect.poll(() => stored(page, SEEN)).toEqual({ version: "test" })
  await app.finish()
  await expect(page.getByTestId("settings-screen")).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(requests).toEqual([])
})

for (const row of [
  { name: "the first run only remembers the version", seed: {} },
  {
    name: "a version seen before, stored as highlights.v1, shows nothing",
    seed: { storage: { "highlights.v1": { version: current } } },
  },
  {
    name: "release notes turned off before, in settings.v3, only remember the version",
    seed: { ...upgraded, settings: { general: { releaseNotes: false } } },
  },
  { name: "an upgrade without a product changelog only remembers the version", seed: upgraded },
]) {
  test(`What's New: ${row.name}`, async ({ page }) => {
    const requests = await blockUpstreamChangelog(page)
    await start(page, row.seed)
    await expect.poll(() => stored(page, SEEN)).toEqual({ version: current })
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(requests).toEqual([])
  })
}

async function blockUpstreamChangelog(page: Page) {
  const requests: string[] = []
  await page.route("https://opencode.ai/changelog.json", (route) => {
    requests.push(route.request().url())

    return route.abort()
  })
  return requests
}

/** Opens Home over one empty project, with this storage, and waits until the window renders. */
async function start(page: Page, seed: SeedInput) {
  await mockWorkspace(page, { name: "Whats New", sessions: [], seed })
  await page.goto("/")
  await expectAppVisible(page.getByRole("main").getByRole("region", { name: "Recent sessions", exact: true }))
  await expectAppVisible(isNarrow(page) ? tabsTrigger(page) : page.getByRole("button", { name: "Settings", exact: true }))
}

function stored(page: Page, key: string) {
  return page.evaluate((name) => localStorage.getItem(name), key).then((raw) => JSON.parse(raw ?? "null"))
}

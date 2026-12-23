import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixtures = {
  host: sourceURL(new URL("./plugin-host.fixture.tsx", import.meta.url)),
  plugin: sourceURL(new URL("../../gui-plugins/src/loginom-gui/catalog.fixture.tsx", import.meta.url)),
}

story("a community skill requires fresh consent each time its dialog opens", async ({ mount, page }) => {
  await mount("ui-line-comment--editor")
  await page.evaluate(async (fixtures) => {
    const { mountPlugins } = await import(fixtures.host)
    const { communitySkillPlugin } = await import(fixtures.plugin)
    // The plugin inherits Loginom GUI's global stores, which load from storage before its setup.
    mountPlugins({ definitions: [communitySkillPlugin] }).release()
  }, fixtures)

  const open = page.getByRole("button", { name: "Open skill details" })
  const dialog = page.getByRole("dialog", { name: "Community skill" })
  const start = dialog.getByRole("button", { name: "Start conversation" })
  const consent = dialog.getByRole("checkbox", { name: /I understand that Loginom did not check this skill/ })
  await open.click()
  await expect(start).toBeDisabled()
  await consent.press("Space")
  await expect(start).toBeEnabled()
  await consent.press("Space")
  await expect(start).toBeDisabled()
  await consent.press("Space")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(page.getByText("No conversation")).toBeVisible()

  await open.click()
  await expect(consent).not.toBeChecked()
  await expect(start).toBeDisabled()
  await consent.press("Space")
  await start.click()
  await expect(page.getByText("Conversation started")).toBeVisible()
})

story("the catalog lists only what can be started", async ({ mount, page }) => {
  await mount("ui-line-comment--editor")
  await page.evaluate(async (fixtures) => {
    const { mountPlugins } = await import(fixtures.host)
    const { catalogPagePlugin } = await import(fixtures.plugin)
    mountPlugins({ definitions: [catalogPagePlugin], builtins: new Set([catalogPagePlugin.id]) }).release()
  }, fixtures)

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const cards = page.getByRole("article")

    // Only what can be started is listed: no upcoming cards, no "Coming soon", no type chip with nothing behind it.
    await expect(cards).toHaveCount(5)
    await expect(page.getByText("Coming soon")).toHaveCount(0)
    for (const name of ["Regression Studio", "Scenario Tournament", "Migration Bridge"])
      await expect(page.getByRole("heading", { name, exact: true })).toHaveCount(0)
    // Nothing that reads the same on every card.
    for (const text of ["Available", "Loginom", "No results from examples in the bundle"])
      await expect(cards.getByText(text, { exact: true })).toHaveCount(0)

    // A handful of cards needs no search and no filters.
    await expect(page.getByRole("group", { name: "Type" })).toHaveCount(0)
    await expect(page.getByRole("searchbox")).toHaveCount(0)

    const improve = cards.filter({ has: page.getByRole("heading", { name: "Improve", exact: true }) })
    await improve.getByRole("button", { name: "Run", exact: true }).click()
    const improveDetail = page.getByRole("dialog", { name: "Improve", exact: true })
    await expect(improveDetail).toContainText("Create a working copy")
    await expect(improveDetail.getByRole("button", { name: "Run", exact: true })).toBeEnabled()
    await page.keyboard.press("Escape")
    await expect(improveDetail).toBeHidden()
  }
})

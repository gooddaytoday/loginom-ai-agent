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

for (const channel of ["prod", "beta"] as const) {
  story(`the ${channel} catalog offers Check and Improve by default`, async ({ mount, page }) => {
    await mount("ui-line-comment--editor")
    await page.evaluate(async ({ fixtures, channel }) => {
      const { mountPlugins } = await import(fixtures.host)
      const { catalogPagePlugin } = await import(fixtures.plugin)
      mountPlugins({
        definitions: [catalogPagePlugin],
        builtins: new Set([catalogPagePlugin.id]),
        apiOverrides: {
          app: () => ({ name: "opencode", version: "", channel, platform: "desktop", packaged: true }),
        },
      }).release()
    }, { fixtures, channel })

    for (const name of ["Check", "Improve"]) {
      const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) })
      await card.getByRole("button", { name: "Run", exact: true }).click()
      const detail = page.getByRole("dialog", { name, exact: true })
      await expect(detail.getByRole("button", { name: "Run", exact: true })).toBeEnabled()
      await page.keyboard.press("Escape")
      await expect(detail).toBeHidden()
    }
  })
}

story("the catalog presents unavailable actions without opening their details", async ({ mount, page }) => {
  await mount("ui-line-comment--editor")
  await page.evaluate(async (fixtures) => {
    const { mountPlugins } = await import(fixtures.host)
    const { catalogPagePlugin } = await import(fixtures.plugin)
    mountPlugins({ definitions: [catalogPagePlugin], builtins: new Set([catalogPagePlugin.id]) }).release()
  }, fixtures)

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const cards = page.getByRole("article")

    for (const name of ["Regression Studio", "Scenario Tournament", "Migration Bridge"]) {
      const card = cards.filter({ has: page.getByRole("heading", { name, exact: true }) })
      await expect(card.getByText("Coming soon", { exact: true })).toBeVisible()
      const start = card.getByRole("button", { name: "Run", exact: true })
      await expect(start).toBeDisabled()
      await start.evaluate((button: HTMLButtonElement) => button.click())
    }

    await expect(page.getByRole("dialog")).toHaveCount(0)
    const improve = cards.filter({ has: page.getByRole("heading", { name: "Improve", exact: true }) })
    await expect(improve.getByText("Coming soon")).toHaveCount(0)
    await improve.getByRole("button", { name: "Run", exact: true }).click()
    const improveDetail = page.getByRole("dialog", { name: "Improve", exact: true })
    await expect(improveDetail).toContainText("Create a working copy")
    await expect(improveDetail.getByRole("button", { name: "Run", exact: true })).toBeEnabled()
    await page.keyboard.press("Escape")
    await expect(improveDetail).toBeHidden()

    const document = cards.filter({ has: page.getByRole("heading", { name: "Document", exact: true }) })
    await document.getByRole("button", { name: "Run", exact: true }).click()
    const detail = page.getByRole("dialog", { name: "Document", exact: true })
    await expect(detail.getByRole("button", { name: "Run", exact: true })).toBeEnabled()
    await page.keyboard.press("Escape")
    await expect(detail).toBeHidden()
  }
})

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

for (const width of [1440, 390]) {
  story(`the own action editor validates and saves documentation options at ${width}px`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mount("ui-line-comment--editor")
    await page.evaluate(async (fixtures) => {
      const { mountPlugins } = await import(fixtures.host)
      const { ownActionPlugin } = await import(fixtures.plugin)
      mountPlugins({ definitions: [ownActionPlugin] }).release()
    }, fixtures)

    await expect(page.getByRole("heading", { name: "New action", exact: true })).toBeVisible()
    const name = page.getByLabel("Name", { exact: true })
    const summary = page.getByLabel("What it does", { exact: true })
    const instructions = page.getByLabel("What documentation do you need?", { exact: true })
    const pdf = page.getByRole("checkbox", { name: "PDF", exact: true })
    const markdown = page.getByRole("checkbox", { name: "Markdown", exact: true })
    const save = page.getByRole("button", { name: "Save action", exact: true })
    await expect(pdf).toBeChecked()
    await name.fill("   ")
    await expect(save).toBeDisabled()
    await name.fill("Department report")
    await summary.fill("Summarizes sources")
    await instructions.fill("List the input files.")
    await pdf.uncheck()
    await expect(save).toBeDisabled()
    await markdown.check()
    await save.click()

    await expect(page.getByRole("heading", { name: "Department report", level: 1 })).toBeVisible()
    await expect(summary).toHaveValue("Summarizes sources")
    await expect(instructions).toHaveValue("List the input files.")
    await expect(markdown).toBeChecked()
    await expect(pdf).not.toBeChecked()
  })
}

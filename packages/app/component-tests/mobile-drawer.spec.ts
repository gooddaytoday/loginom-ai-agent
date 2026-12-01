import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixture = sourceURL(new URL("./mobile-drawer.fixture.tsx", import.meta.url))

story.use({ viewport: { width: 390, height: 844 } })

// The drawer and a dialog over it each block pointer input on the body while open. The one that closes last used to
// restore the other's block, leaving the page without mouse input.
story("a dialog opened from the phone drawer leaves pointer input once both have closed", async ({ mount, page }) => {
  await mount("ui-line-comment--editor")
  await page.evaluate(async (url) => (await import(url)).mountDrawerDialog(), fixture)
  const trigger = page.getByRole("button", { name: "Open navigation", exact: true })
  const drawer = page.getByRole("dialog", { name: "Navigation", exact: true })
  const form = page.getByRole("dialog", { name: "New project", exact: true })

  await trigger.click()
  await drawer.getByRole("button", { name: "New project", exact: true }).click()
  await form.getByRole("textbox", { name: "Project name", exact: true }).fill("Отчёт")
  await form.getByRole("button", { name: "Create", exact: true }).click()
  await expect(form).toBeHidden()
  await expect(drawer).toBeHidden()
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none")

  await trigger.click()
  await expect(drawer).toBeVisible()
})

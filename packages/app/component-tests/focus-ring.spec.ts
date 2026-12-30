import { expect, sourceURL, story } from "../../stories/playwright/story"

story("returns focus to a menu trigger without a ring after a pointer open", async ({ mount, page }) => {
  await mount("ui-menu--basic")
  const trigger = page.getByRole("button", { name: "Open menu" })

  await trigger.click()
  await expect(page.getByRole("menuitem", { name: "Save" })).toBeVisible()
  // The menu takes focus a task after it opens; an Escape before that rings the trigger, which still holds focus.
  await expect(page.getByRole("menu")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "none")
})

story("keeps the ring on a menu trigger after a keyboard open", async ({ mount, page }) => {
  await mount("ui-menu--basic")
  const trigger = page.getByRole("button", { name: "Open menu" })

  await page.keyboard.press("Shift")
  await trigger.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitem", { name: "Save" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "solid")
})

story("keeps the ring on a menu trigger opened from code after a pointer open", async ({ mount, page }) => {
  await mount("ui-menu--programmatic-and-non-modal")
  const trigger = page.getByRole("button", { name: "Controlled" })

  await trigger.click()
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0)
  await page.getByRole("button", { name: "Open from code" }).click()
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "solid")
})

story("leaves focus where an outside click put it when a non-modal menu closes", async ({ mount, page }) => {
  await mount("ui-menu--programmatic-and-non-modal")
  const trigger = page.getByRole("button", { name: "Non-modal" })

  await trigger.click()
  await expect(page.getByRole("menuitem", { name: "Pin" })).toBeVisible()
  // Kobalte starts listening for outside presses a task after the menu opens, queued behind the one that focuses it.
  await expect(page.getByRole("menu")).toBeFocused()
  await page.mouse.click(4, 300)
  await expect(page.getByRole("menuitem", { name: "Pin" })).toHaveCount(0)
  // The close focus restore has run once the story counts it; the click on empty space left focus on the body.
  await expect(page.getByLabel("Non-modal focus restores")).toHaveText("1")
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  await expect(trigger).not.toBeFocused()
})

story("returns focus to a dialog's trigger without a ring after a pointer open", async ({ mount, page }) => {
  await mount("ui-dialog--opened-from-button")
  const trigger = page.getByRole("button", { name: "Choose model" })

  await trigger.click()
  await expect(page.getByText("Alpha and Beta are available.")).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-component="dialog-v2"]')))
    .toBe(true)
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "none")
})

story("keeps the ring on a dialog's trigger after a keyboard open", async ({ mount, page }) => {
  await mount("ui-dialog--opened-from-button")
  const trigger = page.getByRole("button", { name: "Choose model" })

  await page.keyboard.press("Shift")
  await trigger.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByText("Alpha and Beta are available.")).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-component="dialog-v2"]')))
    .toBe(true)
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS("outline-style", "solid")
})

for (const target of ["body", "outside control"] as const) {
  story(`Escape on the ${target} closes only the top dialog and restores its opener`, async ({ mount, page }) => {
    await mount("ui-dialog--opened-from-button")
    const fixture = sourceURL(new URL("./dialog-focus.fixture.tsx", import.meta.url))
    await page.evaluate(async (url) => (await import(url)).mountDialogFocus(), fixture)
    const open = page.getByRole("button", { name: "Open first" })
    const first = page.getByRole("dialog", { name: "First" })
    const second = page.getByRole("dialog", { name: "Second" })

    await open.click()
    const openSecond = first.getByRole("button", { name: "Open second" })
    await openSecond.click()
    await expect(second.getByRole("textbox")).toBeFocused()

    if (target === "body") {
      await second.getByRole("textbox").blur()
      await expect(page.locator("body")).toBeFocused()
    } else {
      const outside = page.getByRole("button", { name: "Outside" })
      await outside.focus()
      await expect(outside).toBeFocused()
    }

    await page.keyboard.press("Escape")
    await expect(second).toBeHidden()
    await expect(first).toBeVisible()
    await expect(openSecond).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(first).toBeHidden()
    await expect(open).toBeFocused()
  })
}

for (const { control, popup, modal } of [
  { control: "Open popover", popup: "Popover action", modal: true },
  { control: "Open menu", popup: "Menu action", modal: false },
  { control: "Pick a fruit", popup: "Apple", modal: false },
]) {
  story(`Escape closes ${control} before its dialog and returns focus to the trigger`, async ({ mount, page }) => {
    await mount("ui-dialog--opened-from-button")
    const fixture = sourceURL(new URL("./dialog-focus.fixture.tsx", import.meta.url))
    await page.evaluate(async ({ url, contained }) => (await import(url)).mountDialogFocus(contained), {
      url: fixture,
      contained: !modal,
    })
    await page.getByRole("button", { name: "Open first" }).click()
    const dialog = page.getByRole("dialog", { name: "First" })
    const trigger = dialog.getByRole("button", { name: control })
    await trigger.click()
    const content = page.getByText(popup, { exact: true })
    await expect(content).toBeVisible()

    if (modal) {
      await content.focus()
      await expect(content).toBeFocused()
    } else {
      await expect(content.locator('xpath=ancestor::*[@role="menu" or @role="listbox"]')).toBeFocused()
    }

    await page.keyboard.press("Escape")
    await expect(content).toBeHidden()
    await expect(dialog).toBeVisible()
    await expect(trigger).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
  })
}

story("Escape keeps a modal dialog open during IME composition", async ({ mount, page }) => {
  await mount("ui-dialog--opened-from-button")
  const fixture = sourceURL(new URL("./dialog-focus.fixture.tsx", import.meta.url))
  await page.evaluate(async (url) => (await import(url)).mountDialogFocus(false), fixture)
  await page.getByRole("button", { name: "Open first" }).click()
  const dialog = page.getByRole("dialog", { name: "First" })
  const trigger = dialog.getByRole("button", { name: "Open second" })
  await trigger.focus()
  await trigger.dispatchEvent("keydown", { key: "Escape", isComposing: true })
  await expect(dialog).toBeVisible()
  await expect(trigger).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
})

story("Escape dismisses a focused tooltip before its modal dialog", async ({ mount, page }) => {
  await mount("ui-dialog--opened-from-button")
  const fixture = sourceURL(new URL("./dialog-focus.fixture.tsx", import.meta.url))
  await page.evaluate(async (url) => (await import(url)).mountDialogFocus(false), fixture)
  await page.getByRole("button", { name: "Open first" }).click()
  const dialog = page.getByRole("dialog", { name: "First" })
  const trigger = dialog.getByRole("button", { name: "Short label" })
  await page.keyboard.press("Shift")
  await trigger.focus()
  const tooltip = page.getByRole("tooltip").filter({ hasText: "Full label" })
  await expect(tooltip).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(tooltip).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(trigger).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
})

story("returns focus to the dialog container if its opener was removed", async ({ mount, page }) => {
  await mount("ui-dialog--opened-from-button")
  const fixture = sourceURL(new URL("./dialog-focus.fixture.tsx", import.meta.url))
  await page.evaluate(async (url) => (await import(url)).mountDialogFocus(), fixture)
  await page.getByRole("button", { name: "Open first" }).click()
  const first = page.getByRole("dialog", { name: "First" })
  await first.getByRole("button", { name: "Remove opener" }).click()
  await page.keyboard.press("Escape")
  await expect(first).toBeHidden()
  await expect(page.getByRole("region", { name: "Dialog container" })).toBeFocused()
})

story("keeps queue rings inside controls under the list fade", async ({ mount, page }) => {
  await mount("session-queue-panel--scrolling")
  const list = page.locator('[data-slot="session-queue-list"]')
  const remove = page.locator('[data-action="session-queue-remove"]').first()

  await expect(list).toHaveCSS("scroll-padding-top", "8px")
  await expect(list).toHaveCSS("scroll-padding-bottom", "12px")
  await page.keyboard.press("Shift")
  await remove.focus()
  await expect(remove).toHaveCSS("outline-style", "solid")
  await expect(remove).toHaveCSS("outline-offset", "-2px")
})

story("leaves no ring on the review toggle after a pointer click", async ({ mount, page }) => {
  await mount("app-session-header-actions--review-toggle")
  const toggle = page.getByRole("button", { name: "Toggle review" })

  await toggle.click()
  // A later key press makes Chromium ring whatever still holds focus, so the click must not leave it there.
  await page.keyboard.press("Shift")
  expect(await toggle.evaluate((element) => element.matches(":focus-visible"))).toBe(false)
  await expect(toggle).toHaveCSS("outline-style", "none")
})

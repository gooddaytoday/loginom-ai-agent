import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixtures = {
  host: sourceURL(new URL("./plugin-host.fixture.tsx", import.meta.url)),
  plugin: sourceURL(new URL("../../gui-plugins/src/loginom-gui/package-check.fixture.tsx", import.meta.url)),
}

for (const width of [1280, 390]) {
  story(`check report links node findings and handles a clean package at ${width}px`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mount("ui-line-comment--editor")
    await page.evaluate(async (fixtures) => {
      const { mountPlugins } = await import(fixtures.host)
      const { packageCheckPlugin } = await import(fixtures.plugin)
      mountPlugins({ definitions: [packageCheckPlugin] }).release()
    }, fixtures)

    const result = page.getByRole("region", { name: "Result", exact: true })
    await expect(result).toContainText("nodes read: 2")
    await expect(result).toContainText("Missing module note")

    if (width === 1280) {
      const headers = result.getByRole("columnheader")
      await expect(headers).toHaveText(["Observation", "Where", "Recommendation"])

      for (const header of await headers.all()) {
        const bounds = await header.boundingBox()
        expect(bounds?.width).toBeGreaterThan(40)
        expect(bounds?.height).toBeGreaterThan(10)
      }
    }

    const link = result.getByRole("button", { name: "Show on diagram" })
    await expect(link).toHaveCount(1)
    await link.click()
    await expect(page.getByText("Repeated filter: 2 nodes", { exact: true })).toBeVisible()
    // A report containing only observations remains readable without an executable action.
    await expect(result.getByRole("button", { name: "Discuss edits in chat" })).toHaveCount(0)
    await page.getByRole("button", { name: "Show an actionable report" }).click()
    await expect(result).toContainText("Findings — 3 · Planned edits — 1")
    await expect(result.getByText("Planned edit", { exact: true })).toHaveCount(1)
    await expect(result.getByText("Needs clarification", { exact: true })).toHaveCount(1)
    await expect(result).toContainText("Regional sales")
    await result.getByRole("button", { name: "Discuss edits in chat" }).click()
    await expect(page.getByText("Conversation opened", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Show a structural report" }).click()
    await expect(result).toContainText("Findings — 4 · Planned edits — 2")
    await expect(result.getByText("Planned edit", { exact: true })).toHaveCount(2)
    await expect(result.getByText("Advice outside the plan", { exact: true })).toHaveCount(1)
    await expect(result).toContainText("Add the “Summary totals” branch")
    await expect(result.getByText("Calculate totals", { exact: true })).toBeVisible()
    await expect(result.getByText("Totals table", { exact: true })).toBeVisible()
    await expect(result).toContainText("Data from “Group” · output 1 → input 1")
    await expect(result).toContainText("Variables from “Calculate totals” · output 1 → input 1")
    await expect(result).toContainText("Run “Totals table” and check the row count (1) and columns (Revenue).")
    await result.getByText("Change parameters", { exact: true }).click()
    await expect(result.locator("details[open] pre")).toContainText("Revenue")
    expect(await result.evaluate((section) => section.scrollWidth <= section.clientWidth)).toBe(true)
    await expect(result.getByRole("button", { name: "Make improvements", exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Show a clean report" }).click()
    await expect(result.getByRole("heading", { name: "No findings in the settings reviewed" })).toBeVisible()
    await expect(link).toHaveCount(0)
    await expect(result.getByRole("button", { name: "Discuss edits in chat" })).toHaveCount(0)
  })
}

import { join } from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixtures = {
  host: sourceURL(new URL("./plugin-host.fixture.tsx", import.meta.url)),
  card: sourceURL(new URL("../../gui-plugins/src/loginom-gui/package-review.fixture.tsx", import.meta.url)),
}

async function mountReviewCard(page: Page) {
  await page.evaluate(async (fixtures) => {
    const { mountPlugins } = await import(fixtures.host)
    const { packageReviewCardFixture } = await import(fixtures.card)
    const { plugin, sessions } = packageReviewCardFixture()
    mountPlugins({ definitions: [plugin], locale: "ru", apiOverrides: { sessions } }).release()
  }, fixtures)
}

async function assertNoCardOverflow(card: Locator) {
  const metrics = await card.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      internalOverflow: el.scrollWidth - el.clientWidth,
      rightOverflow: rect.right - window.innerWidth,
    }
  })
  expect(metrics.internalOverflow).toBeLessThanOrEqual(1)
  expect(metrics.rightOverflow).toBeLessThanOrEqual(1)
}

for (const width of [1280, 390] as const) {
  story(`package review card questions and fix at ${width}px`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 960 })
    await mount("ui-line-comment--editor")
    await mountReviewCard(page)

    const card = page.getByRole("region", { name: /Итог проверки/ })
    await expect(card).toBeVisible()
    await assertNoCardOverflow(card)

    const shotDir = process.env.LOGINOM_REVIEW_SHOT_DIR
    const shot = async (name: string) => {
      if (shotDir) await card.screenshot({ path: join(shotDir, `review-${name}-${width}.png`) })
    }
    await shot("initial")

    // One question at a time; «leave as is» takes the finding out of the fix.
    await expect(card.getByText("Вопрос 1 из 1")).toBeVisible()
    await expect(card.getByRole("button", { name: "Исправить 5" })).toBeEnabled()
    await card.getByRole("button", { name: "Оставить как есть" }).click()
    await expect(card.getByText("Вопрос 1 из 1")).toBeHidden()
    await expect(card.getByRole("button", { name: "Исправить 4" })).toBeEnabled()

    await card.getByRole("button", { name: /Сломаются на новых данных/ }).click()
    await card.locator('[data-finding-id="duplicate-date-filter"]').getByRole("button", { name: "Как устроено" }).click()
    await card.locator('[data-finding-id="duplicate-date-filter"]').getByRole("button", { name: "Не исправлять" }).click()
    await expect(card.getByRole("button", { name: "Исправить 3" })).toBeEnabled()
    await assertNoCardOverflow(card)
    await shot("open")

    await card.getByRole("button", { name: "Исправить 3" }).click()
    await expect(card.getByText(/Отправлено в работу/)).toBeVisible()
    await assertNoCardOverflow(card)
    await shot("submitted")
  })
}

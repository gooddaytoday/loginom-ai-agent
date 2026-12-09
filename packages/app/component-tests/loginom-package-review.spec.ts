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
  story(`package review card selection and submission at ${width}px`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 960 })
    await mount("ui-line-comment--editor")
    await mountReviewCard(page)

    const card = page.getByRole("region", { name: /Итог проверки/ })
    await expect(card).toBeVisible()
    await assertNoCardOverflow(card)

    const submit = card.getByRole("button", { name: /Внести выбранные/ })
    await expect(submit).toBeDisabled()

    const shotDir = process.env.LOGINOM_REVIEW_SHOT_DIR
    if (shotDir) await card.screenshot({ path: join(shotDir, `review-initial-${width}.png`) })

    // Quick-select errors, then select the duplicate-filter structural finding and customize it.
    await card.getByRole("button", { name: /Выбрать ошибки/ }).click()
    await expect(submit).toBeEnabled()

    await card.getByText("Повторяется фильтр по дате продажи").click()
    await card.getByRole("button", { name: /Упаковать ветку в подмодель/ }).click()

    await card.locator('[data-finding-id="duplicate-date-filter"] textarea').fill(
      "Назови подмодель «Фильтр периода» и проверь обе ветки",
    )

    // Add a custom improvement from the analyst.
    await card.getByRole("button", { name: /Добавить своё улучшение/ }).click()
    await card.locator("textarea").last().fill("Отсортируй итоговую таблицу по выручке по убыванию")

    await expect(card.getByRole("button", { name: /Внести выбранные \(3\)/ })).toBeEnabled()
    await assertNoCardOverflow(card)

    if (shotDir) await card.screenshot({ path: join(shotDir, `review-selected-${width}.png`) })

    // Submit the selected plan and verify compact submitted state.
    await card.getByRole("button", { name: /Внести выбранные \(3\)/ }).click()
    await expect(card.getByText(/Отправлено в работу/)).toBeVisible()
    await assertNoCardOverflow(card)

    if (shotDir) await card.screenshot({ path: join(shotDir, `review-submitted-${width}.png`) })
  })
}
